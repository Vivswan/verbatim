// The field script is what a caller points at a session file with an account's key.
//
// Each of these would misreport a run on the caller's account: a half-given endpoint running as if none were
// given, a key echoed in a row, an error line, or bun's own echo of the command.
//
// So would a base URL that already ends in a provider route posted to twice over, a resume whose turn never
// reached the session, or a post sending the key under one header while the harness sends it under another.
//
// The example harness stands in for the shipped harnesses against a local provider stub behind a path prefix, the one
// endpoint a unit test may post to; the stub takes the key under one header alone, as a gateway may require.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { outputFileSync, outputJsonSync, readJsonSync } from "fs-extra/esm";
import type { VerifyResult } from "../../../src/api/entry/index.ts";
import { USER_VARIABLE } from "../../../src/harnesses/contract/harness/launch.ts";
import { NPM_REGISTRY_VARIABLE } from "../../../src/harnesses/contract/harness/npm.ts";
import { harnessNamed } from "../../../src/harnesses/contract/harness/registry.ts";
import { printHarnessRef } from "../../../src/harnesses/contract/records/records.ts";
import { CONFIG_PATH, OWN_PROVIDER } from "../../../src/harnesses/opencode/harness/provider.ts";
import { binaryDir, cacheRoot, PROBE_MODEL } from "../../../src/profile/store/records.ts";
import { readProfile, writeProfile } from "../../../src/profile/store/store.ts";
import type { KeyHeader } from "../../../src/request/records.ts";
import { runCollected } from "../../../src/sandbox/process/util.ts";
import { exampleSessionFile, fixture } from "../../cli/app/fixture.ts";
import { sessionOnlyFile } from "../../harnesses/example/harness/fixtures.ts";
import { WORKSPACE as RECORDED_WORKSPACE } from "../../harnesses/opencode/harness/foreign.ts";
import {
  buildStore,
  droppedConfigurationLine,
  fixtureStore,
  MALFORMED_PROJECT_CONFIGURATION,
  profileUnder,
  type RowsFixture,
  type SchemaFixture,
  SESSION_MODEL,
  fixture as storeFixture,
} from "../../harnesses/opencode/harness/store.ts";
import { CLI_CAP } from "../../helpers/host/constants.ts";
import { tmpdirScope, withVariable } from "../../helpers/host/env.ts";
import { unreachableRegistry } from "../../helpers/host/npm.ts";
import { cacheScope } from "../../helpers/profile/cache.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { EXAMPLE_KEY, type SuiteFixture } from "../../helpers/profile/example.ts";

setDefaultTimeout(CLI_CAP);

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const SCRIPT = join(REPO_ROOT, "scripts", "test_field.ts");
const KEY = "sk-field-test-0123456789";
const ROWS = ["lay", "from", "to", "derived", "check"];
// The one-reply budget the shape post asks for, which tells it from the example's own turn.
const SHAPE_BUDGET = 16;
// What a run with nothing else to say prints on stderr: the check's fence notice, whose backend is this host's.
const FENCE_LINE = /^test_field: fence: [^\n]+\n$/;

/** One request the stub saw: its path, its headers, and its JSON body. */
interface Seen {
  readonly path: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: Record<string, unknown>;
}

/** A file's record under --json: the lines its steps said, verify's and the real ones', and the real step's verdicts beside the five. */
type FieldRecord = VerifyResult & {
  readonly notices: readonly string[];
  readonly real?: {
    readonly resume: { class?: string };
    readonly shape: { class?: string; detail?: string };
  };
};

let fx: SuiteFixture;
let raw: string;
let server: Server | undefined;
// The endpoint behind a path prefix, as a gateway has one: every route hangs under it.
let base: string;
// What a case's flags stand for once the fixture and the stub exist: the session file, and the stub's base, so a
// request a refusal failed to stop would reach the stub and count.
const STAND_INS = new Map<string, () => string>([
  ["RAW", () => raw],
  ["BASE", () => base],
]);
const seen: Seen[] = [];
// Whether the stub refuses the shape post with an error of its own.
let refusesShape = false;
// The one header the stub takes the key under; a call carrying the other form at all is refused, as a provider
// taking one form is.
let takes: KeyHeader = "authorization";

function credentialRefused(headers: IncomingMessage["headers"]): boolean {
  const expected = takes === "authorization" ? `Bearer ${KEY}` : KEY;
  const other: KeyHeader = takes === "authorization" ? "x-api-key" : "authorization";

  return headers[takes] !== expected || headers[other] !== undefined;
}

// A Messages API reply the example accepts; the shape post, the one with the one-reply budget, is refused on demand
// with an error whose message must never reach a line the script prints.
function answer(request: IncomingMessage, response: ServerResponse): void {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
    seen.push({ path: request.url ?? "", headers: request.headers, body });
    if (credentialRefused(request.headers)) {
      response.writeHead(401, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          type: "error",
          error: { type: "authentication_error", message: "invalid x-api-key" },
        }),
      );
      return;
    }
    if (refusesShape && body.max_tokens === SHAPE_BUDGET) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          type: "error",
          error: {
            type: "invalid_request_error",
            code: "unknown_model",
            message: "SECRET-MESSAGE",
          },
        }),
      );
      return;
    }

    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        id: "msg_stub",
        type: "message",
        role: "assistant",
        model: body.model,
        content: [{ type: "text", text: "OK." }],
        stop_reason: "end_turn",
        usage: { input_tokens: 3, output_tokens: 1 },
      }),
    );
  });
}

// The script as a child, the way the tests of the other scripts run theirs.
function run(args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return runCollected([process.execPath, SCRIPT, ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, NO_COLOR: "1" },
  });
}

// The documented launcher, `bun run --silent test:field -- ...`, and its plain form.
function launch(
  silent: boolean,
  args: readonly string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  return runCollected(
    [process.execPath, "run", ...(silent ? ["--silent"] : []), "test:field", "--", ...args],
    { cwd: REPO_ROOT, env: { ...process.env, NO_COLOR: "1" } },
  );
}

function endpointFlags(): string[] {
  return ["--base-url", `${base}/`, "--api-key", KEY];
}

beforeAll(async () => {
  fx = await fixture();
  raw = await exampleSessionFile(fx);
  const listening = createServer(answer);
  server = listening;
  await new Promise<void>((started) => listening.listen(0, "127.0.0.1", started));
  base = `http://127.0.0.1:${(listening.address() as AddressInfo).port}/gateway`;
}, BUILD_CAP);

afterAll(async () => {
  const listening = server;
  if (listening !== undefined) await new Promise<void>((closed) => listening.close(() => closed()));
  await fx[Symbol.asyncDispose]();
});

test.each([
  ["--base-url alone", ["--base-url", "http://127.0.0.1:1"], /go together/],
  ["--api-key alone", ["--api-key", KEY], /go together/],
  ["--header alone", ["--header", "X-Test: 1"], /--header goes with/],
  ["--key-header alone", ["--key-header", "x-api-key"], /--key-header goes with/],
  [
    "a --key-header off the two forms",
    ["--base-url", "BASE", "--api-key", KEY, "--key-header", "bearer"],
    /Allowed choices are x-api-key, authorization/,
  ],
  [
    "a base URL ending in a provider route",
    ["--base-url", "http://127.0.0.1:1/v1/chat/completions", "--api-key", KEY],
    /already ends in the provider route \/chat\/completions/,
  ],
  [
    "a base URL ending in the route a harness appends to its base",
    ["--base-url", "http://127.0.0.1:1/llm/responses", "--api-key", KEY],
    /already ends in the provider route \/responses/,
  ],
  [
    "a base URL with credentials in it",
    ["--base-url", `http://user:${KEY}@127.0.0.1:1`, "--api-key", KEY],
    /carries credentials/,
  ],
  [
    "a base URL with a query",
    ["--base-url", "http://127.0.0.1:1/v1?version=1", "--api-key", KEY],
    /takes no query or fragment/,
  ],
  [
    "a base URL with an empty fragment",
    ["--base-url", "http://127.0.0.1:1/v1#", "--api-key", KEY],
    /takes no query or fragment/,
  ],
  ["an empty key", ["--base-url", "http://127.0.0.1:1", "--api-key", ""], /--api-key is empty/],
  [
    "a header carrying the key with no colon",
    [
      "--base-url",
      "http://127.0.0.1:1",
      "--api-key",
      KEY,
      "--header",
      `Authorization Bearer ${KEY}`,
    ],
    /a header is 'Name: value'/,
  ],
  [
    "a base URL off http",
    ["--base-url", "ftp://127.0.0.1:1", "--api-key", KEY],
    /takes http or https/,
  ],
  [
    "a header without a colon",
    ["--base-url", "http://127.0.0.1:1", "--api-key", KEY, "--header", "broken"],
    /a header is 'Name: value'/,
  ],
  [
    "a header whose name HTTP refuses",
    ["--base-url", "http://127.0.0.1:1", "--api-key", KEY, "--header", "bad name: 1"],
    /--header line 1: a header is 'Name: value', the name an HTTP token/,
  ],
  ["--id with two files", ["--id", "probe-fresh", "RAW"], /--id names one session/],
  [
    "a --header naming authorization",
    ["--base-url", "BASE", "--api-key", KEY, "--header", "Authorization: Bearer x"],
    /Authorization is --api-key's/,
  ],
  [
    "a --header naming content-type",
    ["--base-url", "BASE", "--api-key", KEY, "--header", "content-type: text/plain"],
    /content-type is the request's/,
  ],
  [
    "a --header naming anthropic-version",
    ["--base-url", "BASE", "--api-key", KEY, "--header", "ANTHROPIC-VERSION: 2023-01-01"],
    /ANTHROPIC-VERSION is the request's/,
  ],
  [
    "a --header naming x-api-key",
    ["--base-url", "BASE", "--api-key", KEY, "--header", "X-Api-Key: x"],
    /X-Api-Key is --api-key's/,
  ],
])(
  "%s is a usage refusal with exit 2 before anything runs, the key in no line",
  async (_name, flags, message) => {
    const before = seen.length;

    const outcome = await run([
      "example",
      raw,
      ...flags.map((flag) => STAND_INS.get(flag)?.() ?? flag),
    ]);

    expect(outcome.code).toBe(2);
    expect(outcome.stdout).toBe("");
    expect(outcome.stderr).toMatch(message);
    expect(outcome.stderr).not.toContain(KEY);
    expect(seen.length).toBe(before);
  },
  BUILD_CAP,
);

// Three keys planted in every spelling the line admits: the pair, the equals form, and a pair past a `--` that
// --turn swallowed as its value; every output path is grepped for all three, so a path that bypasses the writer
// shows at once.
const PLANTED = ["sk-plant-alpha-0001", "sk-plant-beta-0002", "sk-plant-gamma-0003"] as const;

function plantedKeys(): string[] {
  return [
    "--api-key",
    PLANTED[0],
    `--api-key=${PLANTED[1]}`,
    "--turn",
    "--",
    "--api-key",
    PLANTED[2],
  ];
}

test.each([
  [
    "a commander diagnostic",
    (keyFile: string): string[] => ["example", keyFile, "--key-header", PLANTED[0]],
    2,
    /^test_field: error: option '--key-header <name>' argument '[^\n]*' is invalid\. [^\n]*\n$/,
  ],
  [
    "a malformed header whose first colon follows the key",
    (keyFile: string): string[] => [
      "example",
      keyFile,
      "--header",
      `Authorization Bearer ${PLANTED[0]}\nX: ${PLANTED[1]}`,
    ],
    2,
    /^test_field: --header line 1: a header is 'Name: value', the name an HTTP token\n$/,
  ],
  [
    "the outer catch",
    (keyFile: string): string[] => [`${PLANTED[1]}@`, keyFile],
    2,
    /^test_field: malformed harness reference "<api-key>@"; expected <name>\[@<version>\]\n$/,
  ],
  [
    "a table heading",
    (keyFile: string): string[] => ["example", keyFile],
    1,
    /^[^\n]*<api-key>\.txt \(example@1\.0\.0\)\n {2}lay {6}failed {3}Error\n/,
  ],
  [
    "a JSON record",
    (keyFile: string): string[] => ["example", keyFile, "--json"],
    1,
    /"file": "[^"\n]*<api-key>\.txt"/,
  ],
])(
  "%s carries none of the three planted keys, whatever spelling gave them",
  async (_name, line, code, shape) => {
    const keyFile = join(fx.work, `${PLANTED[2]}.txt`);
    writeFileSync(keyFile, "not a session");
    const before = seen.length;

    const outcome = await run([...line(keyFile), "--base-url", base, ...plantedKeys()]);

    expect(outcome.code).toBe(code);
    expect(outcome.stdout + outcome.stderr).toMatch(shape);
    for (const key of PLANTED) {
      expect(outcome.stdout).not.toContain(key);
      expect(outcome.stderr).not.toContain(key);
    }
    expect(seen.length).toBe(before);
  },
  BUILD_CAP,
);

// The codex plug-in spells the bearer token form alone; the refusal comes off the registry's declaration, before
// the binary is looked for or anything is laid.
test(
  "a key header form the plug-in does not spell is one refusal line and exit 2 before any binary is looked for",
  async () => {
    const before = seen.length;

    const outcome = await run(["codex", raw, ...endpointFlags(), "--key-header", "x-api-key"]);

    expect(outcome.code).toBe(2);
    expect(outcome.stdout).toBe("");
    expect(outcome.stderr).toBe(
      "test_field: the codex plug-in sends the key as authorization alone; --key-header x-api-key cannot be sent\n",
    );
    expect(seen.length).toBe(before);
  },
  BUILD_CAP,
);

// A key a --header line carries reaches no line: commander's own diagnostic would echo the rejected argument whole,
// so the lines are judged by the script and a refusal names the header at most.
test(
  "a key given through --header alone is echoed nowhere: an owned credential header, a line without a colon, a line whose first colon follows the key, and a value HTTP refuses are each refused by the header's name at most",
  async () => {
    const planted = ["sk-plant-delta-0004", "sk-plant-epsilon-0005", "sk-plant-zeta-0006"] as const;
    const lines = [
      `X-Api-Key: ${planted[0]}`,
      `Authorization: Bearer ${planted[0]}`,
      planted[1],
      `Authorization Bearer ${planted[1]}\nX: ${planted[2]}`,
      `X-Plant: ${planted[2]}\u0001`,
    ];
    const before = seen.length;

    for (const line of lines) {
      const outcome = await run([
        "example",
        raw,
        "--base-url",
        base,
        "--api-key",
        KEY,
        "--header",
        line,
      ]);

      expect(outcome.code, line).toBe(2);
      expect(outcome.stdout, line).toBe("");
      expect(outcome.stderr, line).toMatch(/^test_field: [^\n]*\n$/);
      for (const key of [...planted, KEY]) expect(outcome.stderr, line).not.toContain(key);
    }
    expect(seen.length).toBe(before);
  },
  BUILD_CAP,
);

// A gateway may take the key as x-api-key alone and refuse the bearer form. Against a stub doing the same, the
// harness's own turn and the post agree under each form: both refused under the default, both accepted under
// --key-header x-api-key with the key in x-api-key and no authorization line; the bearer stub above is the control.
test(
  "against a provider taking x-api-key alone, the default form fails the resume and the shape alike, and --key-header x-api-key passes both with the key under x-api-key and no authorization line",
  async () => {
    seen.length = 0;
    takes = "x-api-key";
    let refused: Awaited<ReturnType<typeof run>>;
    let refusedRequests: Seen[];
    let accepted: Awaited<ReturnType<typeof run>>;
    let acceptedRequests: Seen[];
    try {
      refused = await run(["example", raw, ...endpointFlags(), "--json"]);
      refusedRequests = seen.splice(0);
      accepted = await run([
        "example",
        raw,
        ...endpointFlags(),
        "--key-header",
        "x-api-key",
        "--json",
      ]);
      acceptedRequests = seen.splice(0);
    } finally {
      takes = "authorization";
    }

    expect(refused.code).toBe(1);
    const [refusedRecord] = JSON.parse(refused.stdout) as FieldRecord[];
    expect(refusedRecord?.real?.resume).toMatchObject({ outcome: "failed", class: "exit 1" });
    expect(refusedRecord?.real?.shape).toMatchObject({
      outcome: "failed",
      class: "HTTP 401",
      detail: "authentication_error",
    });
    expect(refusedRequests.map((request) => request.headers.authorization)).toEqual([
      `Bearer ${KEY}`,
      `Bearer ${KEY}`,
    ]);
    expect(accepted.stderr).toMatch(FENCE_LINE);
    expect(accepted.code).toBe(0);
    const [record] = JSON.parse(accepted.stdout) as FieldRecord[];
    expect(record?.real?.resume).toMatchObject({ outcome: "ok" });
    expect(record?.real?.shape).toMatchObject({ outcome: "ok" });
    expect(acceptedRequests).toHaveLength(2);
    for (const request of acceptedRequests) {
      expect(request.headers["x-api-key"]).toBe(KEY);
      expect(request.headers).not.toHaveProperty("authorization");
    }
    for (const text of [refused.stdout, refused.stderr, accepted.stdout, accepted.stderr]) {
      expect(text).not.toContain(KEY);
    }
  },
  BUILD_CAP,
);

test(
  "a turn starting with a dash is refused for antigravity before anything runs, since agy reads it as a flag",
  async () => {
    const agy = printHarnessRef({
      name: "antigravity",
      version: harnessNamed("antigravity").lines.current,
    });
    const outcome = await run([agy, raw, ...endpointFlags(), "--turn", "-v"]);

    expect(outcome.code).toBe(2);
    expect(outcome.stdout).toBe("");
    expect(outcome.stderr).toMatch(/^test_field: agy reads a turn starting with a dash as a flag/);
  },
  BUILD_CAP,
);

test.each([
  ["as given, slash and all", (url: string) => `${url}/`],
  ["as the endpoint carries it, the slash off", (url: string) => url],
])(
  "a base URL echoed from the line %s shows as its host",
  async (_name, echoed) => {
    const outcome = await run([
      "example",
      echoed(base),
      "--base-url",
      `${base}/`,
      "--api-key",
      KEY,
    ]);

    expect(outcome.code).toBe(1);
    expect(outcome.stdout).toMatch(
      /^127\.0\.0\.1:\d+ \(example@1\.0\.0\)\n {2}lay {6}failed {3}Error\n/,
    );
    expect(outcome.stdout).not.toContain("http://");
  },
  BUILD_CAP,
);

// A --header line is never echoed, so the one diagnostic that echoes an argument as given is commander's own for an
// option off its choices; the base URL planted there shows as the mask.
test(
  "a base URL with no host echoed in a diagnostic shows as a mask, not as nothing",
  async () => {
    const outcome = await run([
      "example",
      raw,
      "--base-url",
      "file:///tmp/secret-path",
      "--api-key",
      KEY,
      "--key-header",
      "file:///tmp/secret-path",
    ]);

    expect(outcome.code).toBe(2);
    expect(outcome.stderr).toContain("argument '<base-url>' is invalid");
    expect(outcome.stderr).not.toContain("secret-path");
  },
  BUILD_CAP,
);

// A file whose run ends on the from row never ends the batch: verify returns the row, and every record is printed.
// A session-only document (a session record, no trajectory) names no model to derive under, the writers' refusal
// by class; a file that is no session is from's own refusal, the control.
test.each([
  ["a session-only document", "UnwritableDocumentError", sessionOnlyFile],
  [
    "a file that is no session",
    "Error",
    (dir: string): string => {
      const path = join(dir, "not-a-session.json");
      outputFileSync(path, "not a session");

      return path;
    },
  ],
])(
  "%s beside the raw session in a two-file batch is its own from row, both records printed, exit 1 and no stack",
  async (name, failedClass, fileUnder) => {
    const broken = fileUnder(join(fx.work, name.replaceAll(" ", "-")));

    const outcome = await run(["example", broken, raw, "--json"]);

    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toMatch(FENCE_LINE);
    const records = JSON.parse(outcome.stdout) as FieldRecord[];
    expect(records.map((record) => record.file)).toEqual([broken, raw]);
    expect(records[0]?.steps).toMatchObject({
      lay: { outcome: "ok" },
      from: { outcome: "failed", class: failedClass },
      to: { outcome: "skipped", after: "from" },
      derived: { outcome: "skipped", after: "from" },
      check: { outcome: "skipped", after: "from" },
    });
    expect(Object.values(records[1]?.steps ?? {}).map((verdict) => verdict.outcome)).toEqual([
      "ok",
      "ok",
      "ok",
      "ok",
      "ok",
    ]);
  },
  BUILD_CAP,
);

test(
  "a malformed harness reference is one refusal line and exit 2, not a stack",
  async () => {
    const outcome = await run(["bogus@", raw]);

    expect(outcome.code).toBe(2);
    expect(outcome.stdout).toBe("");
    expect(outcome.stderr).toBe(
      'test_field: malformed harness reference "bogus@"; expected <name>[@<version>]\n',
    );
  },
  BUILD_CAP,
);

test(
  "without an endpoint the table has the five rows alone, nothing is posted, and the scratch root is gone",
  async () => {
    using scope = tmpdirScope("verbatim-field-tmp-");
    const before = seen.length;

    const outcome = await run(["example", raw]);

    expect(outcome.stderr).toMatch(FENCE_LINE);
    expect(outcome.code).toBe(0);
    const steps = outcome.stdout
      .split("\n")
      .filter((line) => line.startsWith("  "))
      .map((line) => line.trim().split(/\s+/)[0]);
    expect(steps).toEqual(ROWS);
    expect(seen.length).toBe(before);
    expect(scope.leftovers()).toEqual([]);
  },
  BUILD_CAP,
);

// The documented launcher is what a caller types; the plain form is the control that the echo it suppresses is
// real, so the silent form's clean stderr is evidence and not an idle assertion.
test(
  "through the documented launcher the example resumes against the stub behind its path prefix with the key and headers its plug-in's env hands it, the derived request is posted with a one-reply budget, and no line prints the key; plain, it echoes",
  async () => {
    using scope = tmpdirScope("verbatim-field-tmp-");
    seen.length = 0;

    const outcome = await launch(true, [
      "example",
      raw,
      ...endpointFlags(),
      "--header",
      "X-Test: 1",
      "--header",
      "anthropic-beta: feature-one",
      "--header",
      "anthropic-beta: feature-two",
    ]);
    const requests = [...seen];
    const echoed = await launch(false, ["example", raw, ...endpointFlags()]);

    expect(outcome.stderr).toMatch(FENCE_LINE);
    expect(outcome.code).toBe(0);
    expect(outcome.stdout).toMatch(
      /\n {2}resume {3}ok {7}replied; 2 new steps\n {2}shape {4}ok {7}HTTP 200\n$/,
    );
    expect(outcome.stdout).not.toContain(KEY);
    expect(outcome.stderr).not.toContain(KEY);
    const [resumed, shape, ...more] = requests;
    expect(more).toEqual([]);
    expect(resumed?.path).toBe("/gateway/v1/messages");
    expect(resumed?.body.max_tokens).not.toBe(SHAPE_BUDGET);
    expect(resumed?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(resumed?.headers["x-api-key"]).toBeUndefined();
    expect(resumed?.headers["anthropic-beta"]).toBe("feature-one, feature-two");
    expect(resumed?.headers["x-test"]).toBe("1");
    expect(shape?.path).toBe("/gateway/v1/messages");
    expect(shape?.body.max_tokens).toBe(SHAPE_BUDGET);
    expect(shape?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(shape?.headers["x-api-key"]).toBeUndefined();
    expect(shape?.headers["content-type"]).toBe("application/json");
    expect(shape?.headers["anthropic-version"]).toBe("2023-06-01");
    expect(shape?.headers["x-test"]).toBe("1");
    expect(shape?.headers["anthropic-beta"]).toBe("feature-one, feature-two");
    expect(echoed.stderr).toContain(KEY);
    expect(echoed.stdout).not.toContain(KEY);
    expect(scope.leftovers()).toEqual([]);
  },
  BUILD_CAP,
);

// The example answers a slash command itself with no model call, so the session is untouched: the negative control
// for the reply verdict, which exit 0 alone would pass; no request is derived for such a turn either, so the shape
// post waits on the derived step.
test(
  "a turn the harness answers without the model is a failed resume row, no reply, and the shape post waits on the derived step",
  async () => {
    seen.length = 0;

    const outcome = await run(["example", raw, ...endpointFlags(), "--turn", "/status"]);

    expect(outcome.code).toBe(1);
    expect(outcome.stdout).toMatch(
      /\n {2}derived {2}failed {3}Error\n {2}check {4}failed {3}Error\n {2}resume {3}failed {3}no reply\n {2}shape {4}skipped {2}after derived\n$/,
    );
    expect(seen).toEqual([]);
  },
  BUILD_CAP,
);

test(
  "a provider that refuses the shape is a failed shape row with the status, its error's type and code in the JSON and its message nowhere, and exit 1",
  async () => {
    seen.length = 0;
    refusesShape = true;

    const outcome = await run(["example", raw, ...endpointFlags(), "--json"]);
    refusesShape = false;

    expect(outcome.stderr).toMatch(FENCE_LINE);
    expect(outcome.code).toBe(1);
    for (const text of [outcome.stdout, outcome.stderr]) {
      expect(text).not.toContain("SECRET-MESSAGE");
      expect(text).not.toContain(KEY);
    }
    const [record] = JSON.parse(outcome.stdout) as FieldRecord[];
    expect(record?.real?.shape).toMatchObject({
      outcome: "failed",
      class: "HTTP 400",
      detail: "invalid_request_error: unknown_model",
    });
    expect(record?.real?.resume).toMatchObject({ outcome: "ok" });
    expect(seen.map((request) => request.body.max_tokens === SHAPE_BUDGET)).toEqual([false, true]);
  },
  BUILD_CAP,
);

// The field run resumes the real harness under the string the request ran under, never the label a session
// records: the stub sees the id as the resumed turn's model and as the shape post's, and the record carries it as
// `launchModel` beside the asked label; a label under several ids runs nothing, the resume and the shape failing on
// the derived row's refusal, so no request reaches the provider under the label.
test(
  "--model naming a label resumes the harness under the id it resolves to, the record naming both; a label under several ids resumes nothing and says why",
  async () => {
    const cache = cacheRoot(process.env);
    const exact = await readProfile(cache, EXAMPLE_KEY);
    // Every profile of the version carries the listing's table; one planted under another id stands in for the
    // rest, the probe name's own left as built, and nothing stands under a label itself.
    await writeProfile(cache, {
      ...exact,
      model: "sibling-model",
      model_labels: [
        { id: PROBE_MODEL, label: "Field Label (High)" },
        { id: PROBE_MODEL, label: "Twin Label" },
        { id: "other-model", label: "Twin Label" },
      ],
    });
    seen.length = 0;

    const under = await run([
      "example",
      raw,
      ...endpointFlags(),
      "--json",
      "--model",
      "Field Label (High)",
    ]);

    expect(under.code).toBe(0);
    const [record] = JSON.parse(under.stdout) as FieldRecord[];
    expect([record?.model, record?.launchModel]).toEqual(["Field Label (High)", PROBE_MODEL]);
    expect(record?.real?.resume).toMatchObject({ outcome: "ok" });
    expect(seen.map((request) => request.body.model)).toEqual([PROBE_MODEL, PROBE_MODEL]);

    seen.length = 0;
    const twin = await run(["example", raw, ...endpointFlags(), "--json", "--model", "Twin Label"]);

    expect(twin.code).toBe(1);
    const [twinRecord] = JSON.parse(twin.stdout) as FieldRecord[];
    expect(twinRecord?.launchModel).toBeUndefined();
    expect(twinRecord?.real?.resume).toMatchObject({
      outcome: "failed",
      detail: expect.stringContaining("resolves to no one id"),
    });
    expect(twinRecord?.real?.shape).toMatchObject({ outcome: "skipped" });
    expect(seen).toEqual([]);
  },
  BUILD_CAP,
);

// What a file's steps say reaches the tester on stderr and in the record's `notices`, once per file, whichever step
// says it: the opencode plug-in under its planted profile, the registry unreachable so every fetch fails. A project
// configuration the derive refuses keeps verify from fetching, so the resume is the fetch line's one source.
const DROPPED_STEPS = { derived: { outcome: "ok" }, check: { outcome: "failed" } };
const REFUSED_STEPS = { derived: { outcome: "failed" }, check: { outcome: "failed" } };
const FAILED_FETCH = {
  outcome: "failed",
  detail: expect.stringContaining("binary could not be fetched: "),
};

test.each([
  [
    "offline, a project configuration the harness drops",
    MALFORMED_PROJECT_CONFIGURATION,
    (): string[] => [],
    (dropped: string, fetching: string): string[] => [dropped, fetching],
    DROPPED_STEPS,
    undefined,
  ],
  [
    "with an endpoint, a project configuration the harness drops",
    MALFORMED_PROJECT_CONFIGURATION,
    endpointFlags,
    (dropped: string, fetching: string): string[] => [dropped, fetching],
    DROPPED_STEPS,
    { resume: FAILED_FETCH, shape: { outcome: "ok", note: "HTTP 200" } },
  ],
  [
    "with an endpoint, a project configuration the derive refuses",
    '{ "model": "openai/example-model" }',
    endpointFlags,
    (_dropped: string, fetching: string): string[] => [fetching],
    REFUSED_STEPS,
    { resume: FAILED_FETCH, shape: { outcome: "skipped", after: "derived" } },
  ],
])(
  "%s: what the steps say is on stderr and in the record's notices, once per file",
  async (name, configuration, flags, linesOf, steps, real) => {
    const slug = name.replaceAll(/[^a-z]+/g, "-");
    const planted = profileUnder(SESSION_MODEL);
    await writeProfile(cacheRoot(process.env), planted);
    const store = fixtureStore(join(fx.work, `${slug}-store`));
    const workspace = join(fx.work, `${slug}-workspace`);
    outputFileSync(join(workspace, "opencode.json"), configuration);

    const outcome = await withVariable(NPM_REGISTRY_VARIABLE, await unreachableRegistry(), () =>
      run([
        printHarnessRef(planted.harness),
        store,
        "--workspace",
        workspace,
        ...flags(),
        "--json",
      ]),
    );

    const dropped = droppedConfigurationLine(join(RECORDED_WORKSPACE, "opencode.json"));
    const fetching = `fetching ${printHarnessRef(planted.harness)} into ${binaryDir(cacheRoot(process.env), planted.harness)}`;
    const lines = linesOf(dropped, fetching);
    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toBe(lines.map((line) => `test_field: ${line}\n`).join(""));
    const [record] = JSON.parse(outcome.stdout) as FieldRecord[];
    expect(record?.notices).toEqual(lines);
    expect(record?.steps).toMatchObject(steps);
    if (real === undefined) expect(record?.real).toBeUndefined();
    else expect(record?.real).toMatchObject(real);
  },
  BUILD_CAP,
);

// The fixture rows claim a workspace that is not on this machine, which a resume names and runs nothing under, so
// they claim `workspace` instead: the project's worktree and each session's directory.
function claiming(rows: RowsFixture, workspace: string): RowsFixture {
  return {
    ...rows,
    project: (rows.project ?? []).map((row) => ({ ...row, worktree: workspace })),
    session_v2: (rows.session_v2 ?? []).map((row) => ({ ...row, directory: workspace })),
  };
}

// The field resume composed the harness's environment apart from the fence's, so a user-home configuration's
// `{env:USER}` token read the account under the derive (runEnvironmentOf) and nothing under the resume's launch:
// the file the launch wrote carried "" where the derived request carried the account, and an entry named by the
// token was not found. The account, the zone and the shell are named for the run, so no host's stands in an
// assertion. The binary is a node program planted in a cache of the test's own, since the real harness never runs
// here: it keeps the file the launch wrote and the environment it started with, and answers nothing, so the resume
// row reads no reply.
test(
  "the resume's launch substitutes a user-home configuration under the account the derive substitutes under, and the harness starts with the account, zone and shell the fence hands",
  async () => {
    const account = "example-user";
    const zone = "Pacific/Auckland";
    const shell = "/bin/sh";
    using cache = cacheScope();
    const planted = profileUnder(SESSION_MODEL);
    await writeProfile(cache.root, planted);
    const root = join(fx.work, "resume-environment");
    const workspace = join(root, "workspace");
    mkdirSync(workspace, { recursive: true });
    const store = buildStore(
      join(root, "store"),
      storeFixture<SchemaFixture>("schema.json"),
      claiming(storeFixture<RowsFixture>("session.json"), workspace),
    );
    const userHome = join(root, "user-home");
    outputJsonSync(join(userHome, CONFIG_PATH), {
      providers: { [OWN_PROVIDER]: { headers: { "X-User": `{env:${USER_VARIABLE}}` } } },
    });
    const written = join(root, "written.json");
    const started = join(root, "started.json");
    const folder = binaryDir(cache.root, planted.harness);
    const binary = join("bin", planted.harness.name);
    outputFileSync(
      join(folder, binary),
      [
        "#!/usr/bin/env node",
        'const { copyFileSync, writeFileSync } = require("node:fs");',
        `copyFileSync(process.env.OPENCODE_CONFIG, ${JSON.stringify(written)});`,
        `writeFileSync(${JSON.stringify(started)}, JSON.stringify(process.env));`,
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    outputJsonSync(join(folder, "binary.json"), { path: binary, version: planted.harness.version });
    seen.length = 0;
    const registry = await unreachableRegistry();

    const outcome = await withVariable(USER_VARIABLE, account, () =>
      withVariable("TZ", zone, () =>
        withVariable("SHELL", shell, () =>
          withVariable(NPM_REGISTRY_VARIABLE, registry, () =>
            run([
              planted.harness.name,
              store,
              "--workspace",
              workspace,
              "--user-home",
              userHome,
              ...endpointFlags(),
              "--json",
            ]),
          ),
        ),
      ),
    );

    expect(outcome.code).toBe(1);
    const [record] = JSON.parse(outcome.stdout) as FieldRecord[];
    expect(record?.steps).toMatchObject({ to: { outcome: "ok" }, derived: { outcome: "ok" } });
    expect(record?.real).toMatchObject({
      resume: { outcome: "failed", class: "no reply" },
      shape: { outcome: "ok" },
    });
    const [shape, ...more] = seen;
    expect(more).toEqual([]);
    const file = readJsonSync(written) as {
      providers: Record<string, { headers?: Record<string, string> }>;
    };
    expect([shape?.headers["x-user"], file.providers[OWN_PROVIDER]?.headers?.["X-User"]]).toEqual([
      account,
      account,
    ]);
    const environment = readJsonSync(started) as Record<string, string>;
    expect([environment[USER_VARIABLE], environment.TZ, environment.SHELL]).toEqual([
      account,
      zone,
      shell,
    ]);
  },
  BUILD_CAP,
);
