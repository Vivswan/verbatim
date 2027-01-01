// The suite's fetch against what GitHub does on a bad minute. The incident: a 504 from the archive URL turned a unit
// shard red on a tree with nothing wrong in it. A 504, a dropped connection, or a body cut short is asked again. The
// suite then lands whole. A 5xx on every try is refused after ATTEMPTS, naming the URL and the status. A 404 is
// refused at once: the pin is wrong, not GitHub. A suite already in the cache asks for nothing. The cache step in
// checks.yml is held to the script, since a drifted path or key leaves the cache cold or stale in silence.
import { expect, setDefaultTimeout, test } from "bun:test";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempDisposableSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import {
  ATIF_SPEC_CACHE,
  ATTEMPTS,
  FETCH_COMMAND,
  fetchSuite,
} from "../../../scripts/fetch_atif_conformance.ts";
import { pathsUnder } from "../../../src/shared/fs.ts";
import { CHILD_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(CHILD_CAP);

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const SCRIPT = fileURLToPath(import.meta.resolve("../../../scripts/fetch_atif_conformance.ts"));
const CHECKS_WORKFLOW = join(".github", "workflows", "checks.yml");
const PREFIX = "verbatim-conformance-test-";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const TOP = `atif-${COMMIT}`;
const KEPT = [
  "conformance/rules.json",
  "spec/v2.0/examples/minimal.jsonl",
  "spec/v2.0/schema/atif-record.schema.json",
];
const DROPPED = ["README.md", "spec/v1.0/schema/atif-record.schema.json"];
const FETCHED: readonly [name: string, first: readonly Answer[], reported: string | undefined][] = [
  ["a 504 then a 200", [504], `HTTP 504; attempt 1 of ${ATTEMPTS}, the next in 1 ms`],
  ["a dropped connection then a 200", ["drop"], undefined],
  ["a body cut short then a 200", ["cut"], undefined],
];
const REFUSED: readonly [
  name: string,
  then: number,
  asked: number,
  waits: readonly number[],
  failure: string,
][] = [
  ["a 500 on every try", 500, ATTEMPTS, [1, 2, 4], `HTTP 500 after ${ATTEMPTS} attempts`],
  ["a 404", 404, 1, [], "HTTP 404"],
];

/**
 * A status, "drop" for a connection closed before any response, or "cut" for one closed after the headers and a
 * part of the body they declared whole.
 */
type Answer = number | "drop" | "cut";

interface Archive extends AsyncDisposable {
  readonly url: string;
  /** Every answer given, in request order. */
  readonly served: readonly Answer[];
}

interface Workflow {
  jobs: { unit: { steps: { uses?: string; run?: string; with?: Record<string, string> }[] } };
}

/** `path` relative to the repository root with forward slashes, as the workflow spells it on every OS. */
function workflowPath(path: string): string {
  return relative(REPO_ROOT, path).split(sep).join("/");
}

/**
 * A loopback GitHub serving the archive at `url`, laid out as GitHub's: one top-level directory holding the trees
 * the script keeps and two it drops. `first` answers in order, then `then` on every later request.
 */
async function serveArchive(first: readonly Answer[], then: Answer): Promise<Archive> {
  const files = Object.fromEntries([...KEPT, ...DROPPED].map((file) => [`${TOP}/${file}`, "{}\n"]));
  const bytes = await new Bun.Archive(files, { compress: "gzip" }).bytes();
  const served: Answer[] = [];

  const server = createServer((request, response) => {
    const answer = first[served.length] ?? then;
    served.push(answer);
    if (answer === "drop") {
      request.socket.destroy();
    } else if (answer === "cut") {
      response.writeHead(200, { "content-length": String(bytes.length) });
      response.write(bytes.subarray(0, 16), () => request.socket.destroy());
    } else if (answer === 200) {
      response.writeHead(200, { "content-type": "application/gzip" }).end(bytes);
    } else {
      response.writeHead(answer).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the archive server has no TCP address after listening");
  }

  return {
    url: `http://127.0.0.1:${address.port}/${COMMIT}.tar.gz`,
    served,
    [Symbol.asyncDispose]: () => server[Symbol.asyncDispose](),
  };
}

test.each(FETCHED)(
  "after %s the suite lands whole, the kept paths alone, the staging gone, and each failed attempt was told with the URL and what failed",
  async (_name, first, reported) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), PREFIX));
    await using archive = await serveArchive(first, 200);
    const cache = join(scratch.path, "cache", COMMIT);
    const told: string[] = [];

    const fetched = await fetchSuite(archive.url, cache, {
      backoffMs: 1,
      report: (line) => told.push(line),
    });

    expect(fetched).toBe(true);
    expect(archive.served).toEqual([...first, 200]);
    expect(pathsUnder(cache, (entry) => entry.isFile())).toEqual(KEPT);
    expect(readdirSync(dirname(cache))).toEqual([basename(cache)]);
    expect(told.length).toBe(first.length);
    expect(told.every((line) => line.startsWith(`${archive.url}: `))).toBe(true);
    // The dropped and cut rows are told in the runtime's own words, which the prefix above alone pins.
    if (reported !== undefined) expect(told).toEqual([`${archive.url}: ${reported}`]);
  },
);

test.each(REFUSED)(
  "%s is refused naming the URL and the status, after as many requests as the bound allows, and nothing lands",
  async (_name, then, asked, waits, failure) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), PREFIX));
    await using archive = await serveArchive([], then);
    const cache = join(scratch.path, "cache", COMMIT);
    const told: string[] = [];

    const fetch = fetchSuite(archive.url, cache, {
      backoffMs: 1,
      report: (line) => told.push(line),
    });

    await expect(fetch).rejects.toThrow(`${archive.url}: ${failure}`);
    expect(archive.served.length).toBe(asked);
    expect(told).toEqual(
      waits.map(
        (wait, i) =>
          `${archive.url}: HTTP ${then}; attempt ${i + 1} of ${ATTEMPTS}, the next in ${wait} ms`,
      ),
    );
    expect(existsSync(dirname(cache))).toBe(false);
  },
);

test("a suite already in the cache is left as it is, and nothing is asked for", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), PREFIX));
  await using archive = await serveArchive([], 200);
  const cache = join(scratch.path, "cache", COMMIT);
  mkdirSync(cache, { recursive: true });

  const fetched = await fetchSuite(archive.url, cache, { backoffMs: 1, report: () => {} });

  expect(fetched).toBe(false);
  expect(archive.served).toEqual([]);
  expect(pathsUnder(cache, () => true)).toEqual([]);
});

test("checks.yml keeps the directory the script fills in the Actions cache under a key hashing the script itself, the pin and the kept paths both living there, and restores it before the fetch runs", () => {
  const workflow = parse(readFileSync(join(REPO_ROOT, CHECKS_WORKFLOW), "utf8")) as Workflow;
  const steps = workflow.jobs.unit.steps;
  const cache = steps.findIndex((step) => step.uses?.startsWith("actions/cache@") === true);
  const fetch = steps.findIndex((step) => step.run === FETCH_COMMAND);

  expect(cache).toBeGreaterThanOrEqual(0);
  expect(cache).toBeLessThan(fetch);
  expect(steps[cache]?.with?.path).toBe(workflowPath(dirname(ATIF_SPEC_CACHE)));
  expect(steps[cache]?.with?.key).toContain(`\${{ hashFiles('${workflowPath(SCRIPT)}') }}`);
});
