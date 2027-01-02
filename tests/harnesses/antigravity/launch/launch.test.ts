// `binary` must report an absent agy as absent; `fetch` must install only the one version the manifest names,
// and only bytes the manifest's digest vouches for; and a turn whose output is not one JSON result must refuse
// without echoing it. The installed binary itself, env, resume, and compaction included, is the release
// tier's, where the fence proves the gateway variables point agy at the recorder.
import { expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { escapeRegExp } from "es-toolkit";
import { harness } from "../../../../src/harnesses/antigravity/harness/harness.ts";
import {
  binaryOn,
  continuous,
  continuousArgs,
  fetchRelease,
  latestRelease,
  launch,
  QUIET_VARIABLES,
} from "../../../../src/harnesses/antigravity/launch/launch.ts";
import { locate } from "../../../../src/harnesses/antigravity/session/locate.ts";
import { fenceStart } from "../../../helpers/contract/placement.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";
import { withVariable } from "../../../helpers/host/env.ts";
import { tarballOf } from "../../../helpers/host/npm.ts";
import { REAL_ENDPOINT, recorderEndpointOf } from "../../../helpers/launch/endpoints.ts";
import { withScratch } from "../harness/shared.ts";

setDefaultTimeout(CHILD_CAP);

const RECORDER = recorderEndpointOf(harness, "probe-model");

interface Release extends AsyncDisposable {
  readonly url: string;
}

// A loopback release server: the manifest at /manifest.json and a tarball holding one `antigravity` script,
// without the executable bit, which the fetch is to set.
async function serveRelease(dir: string, sha512?: string): Promise<Release> {
  const source = join(dir, "source");
  mkdirSync(source);
  writeFileSync(join(source, "antigravity"), "#!/bin/sh\necho example\n", { mode: 0o644 });
  const bytes = await (await tarballOf(source, ["antigravity"])).bytes();
  const digest = sha512 ?? createHash("sha512").update(bytes).digest("hex");

  const server: Server = createServer((request, response) => {
    if (request.url === "/manifest.json") {
      const manifest = {
        version: "9.9.9",
        url: `http://127.0.0.1:${port}/cli.tar.gz`,
        sha512: digest,
      };
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(manifest));
    } else if (request.url === "/cli.tar.gz") {
      response.writeHead(200, { "content-type": "application/gzip" }).end(bytes);
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;

  return {
    url: `http://127.0.0.1:${port}/manifest.json`,
    [Symbol.asyncDispose]: () => server[Symbol.asyncDispose](),
  };
}

test("binary is undefined when no directory on the search path holds agy", async () => {
  await withScratch(async (dir) => {
    expect(await binaryOn(dir)).toBeUndefined();
  });
});

// The version probe runs agy on this host, outside any fence, so it carries the auto-update switch a run carries
// (GAPS `quiet`), over the parent's own value; the stub exits on another value, which binaryOn reports.
test("binaryOn's --version runs under the auto-update switch a run carries, over the parent's value", async () => {
  await withScratch(async (dir) => {
    const path = join(dir, "agy");
    // The documented switch is spelled at the spawned executable, the one boundary a reader of the page can check.
    writeFileSync(
      path,
      '#!/bin/sh\n[ "$AGY_CLI_DISABLE_AUTO_UPDATE" = "true" ] || { echo "AGY_CLI_DISABLE_AUTO_UPDATE is not true" >&2; exit 5; }\necho 1.2.3\n',
      { mode: 0o755 },
    );
    const found = await withVariable("AGY_CLI_DISABLE_AUTO_UPDATE", "false", () => binaryOn(dir));
    expect(found).toEqual({ path, version: "1.2.3" });
  });
});

test("latest is the one version the manifest names, and fetch installs it as an executable agy under the directory given, and nothing else", async () => {
  await withScratch(async (dir) => {
    await using release = await serveRelease(dir);
    const into = join(dir, "into");

    const version = await latestRelease(release.url);
    const binary = await fetchRelease(release.url, version, into);

    expect(version).toBe("9.9.9");
    expect(binary).toEqual({ path: join(into, "agy"), version: "9.9.9" });
    expect(readdirSync(into)).toEqual(["agy"]);
    expect(() => accessSync(binary.path, constants.X_OK)).not.toThrow();
    expect(readFileSync(binary.path, "utf8")).toContain("echo example");
    expect(readFileSync(binary.path, "utf8")).not.toContain("tar.gz");
  });
});

test("fetch refuses any version but the manifest's, naming the one offered", async () => {
  await withScratch(async (dir) => {
    await using release = await serveRelease(dir);
    await expect(fetchRelease(release.url, "1.0.0", join(dir, "into"))).rejects.toThrow("9.9.9");
  });
});

test("fetch refuses a download whose sha512 is not the manifest's", async () => {
  await withScratch(async (dir) => {
    await using release = await serveRelease(dir, "00".repeat(64));
    await expect(fetchRelease(release.url, "9.9.9", join(dir, "into"))).rejects.toThrow("sha512");
  });
});

// Measured on agy 1.6.5 in the fence, one turn per string handed to the gateway list (GAPS `model-labels`): agy
// stores its catalog label as the configured name of the ids it labels, so a session read from the store names the
// label, and the label handed back as a model string is a name agy does not know (a hash placeholder, the label
// sent as the body's model). Every string goes to the gateway list as given, the label too, and env maps nothing:
// the build and the request path resolve a label to its id (`modelUnder`) before any run, the profile stored and
// read under the id, so what agy is handed is an id or a string in no row.
test("env names HOME as the one home beside the gateway variables, the recorder's base as given since it ends in /v1, asks for every string as given, a label included, and refuses a placement with two homes", async () => {
  const input = {
    home: "/tmp/example-home",
    userHome: "/tmp/example-home/",
    workspace: "/tmp/example-work",
    endpoint: RECORDER,
    window: undefined,
    tempDir: "/tmp/example-temp",
    runtimeDir: "/tmp/example-runtime",
    environment: fenceStart("/tmp/example-home/", "/tmp/example-temp"),
    model: "probe-model",
    sessionId: "e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0",
  };
  const asked = async (model: string) =>
    (await launch.env({ ...input, model })).AGY_LLM_GATEWAY_MODELS;

  expect(await launch.env(input)).toEqual({
    HOME: "/tmp/example-home",
    AGY_LLM_GATEWAY_URL: "http://127.0.0.1:4242/v1",
    AGY_LLM_GATEWAY_API_KEY: RECORDER.key,
    AGY_LLM_GATEWAY_WIRE_PROTOCOL: "openai",
    AGY_LLM_GATEWAY_MODELS: "probe-model",
    ...QUIET_VARIABLES,
  });
  expect(await asked("Gemini 4 Neon (High)")).toBe("Gemini 4 Neon (High)");
  expect(await asked("gemini-4-neon")).toBe("gemini-4-neon");
  await expect(launch.env({ ...input, userHome: "/tmp/example-other" })).rejects.toThrow(
    "the harness home must be the user home",
  );
});

// A real provider's endpoint off /v1: agy posts to /v1/chat/completions relative to the gateway URL unless it ends
// in /v1 (GAPS `gateway-url`; the recorder case above pins that branch), so the base goes as its /chat/completions
// route with a `#`, path kept; the key is the gateway's; the headers are one JSON object, a repeated name's values joined.
test("env spells a real endpoint off /v1 as its /chat/completions route ending in a fragment mark, with the key and the headers as one JSON object, a repeated name's values joined", async () => {
  const variables = await launch.env({
    home: "/tmp/example-home",
    userHome: "/tmp/example-home",
    workspace: "/tmp/example-work",
    endpoint: REAL_ENDPOINT,
    window: undefined,
    tempDir: "/tmp/example-temp",
    runtimeDir: "/tmp/example-runtime",
    environment: fenceStart("/tmp/example-home", "/tmp/example-temp"),
    model: "probe-model",
    sessionId: "e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0",
  });

  expect(variables).toMatchObject({
    AGY_LLM_GATEWAY_URL: "https://gateway.example.com/llm/chat/completions#",
    AGY_LLM_GATEWAY_API_KEY: REAL_ENDPOINT.key,
    AGY_LLM_GATEWAY_HEADERS: JSON.stringify({
      "anthropic-beta": "feature-one, feature-two",
      "x-test": "1",
    }),
  });
});

test("a resume whose harness home is not its user home is refused by name before the store is written or the binary runs", async () => {
  await withScratch(async (dir) => {
    const home = join(dir, "home");

    await expect(
      launch.resume({
        home,
        userHome: join(dir, "other"),
        workspace: dir,
        sessionId: "e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0",
        text: "Hi.",
        binary: { path: join(dir, "no-such-agy"), version: "0.0.0" },
      }),
    ).rejects.toThrow("the harness home must be the user home");
    expect(existsSync(home)).toBe(false);
  });
});

test("agy output that is not one JSON result refuses by name without echoing it, and a failed exit by its code and stderr's first non-blank line", async () => {
  await withScratch(async (dir) => {
    const fake = join(dir, "agy");
    writeFileSync(fake, "#!/bin/sh\necho 'Updating...'\necho 'not json'\n", { mode: 0o755 });
    const home = join(dir, "home");
    const workspace = join(dir, "workspace");
    mkdirSync(workspace);

    const run = launch.resume({
      home,
      userHome: home,
      workspace,
      sessionId: "e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0",
      text: "Hi.",
      binary: { path: fake, version: "0.0.0" },
    });

    // The whole diagnostic: the refusal names the conversation and nothing agy printed.
    await expect(run).rejects.toThrow(
      /^agy --conversation e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0 printed no JSON result$/,
    );

    // stderr's first non-blank line alone is the diagnostic, on stderr's first line or after a blank one: the rest
    // of stderr and all of stdout stay out of it.
    const leads = [
      ["the diagnostic on the first line", ""],
      ["the diagnostic after a blank line", "echo '' >&2\n"],
    ] as const;
    for (const [name, lead] of leads) {
      writeFileSync(
        fake,
        `#!/bin/sh\necho 'not json'\n${lead}echo 'gateway down' >&2\necho 'token secret' >&2\nexit 3\n`,
        { mode: 0o755 },
      );
      await expect(
        launch.resume({
          home,
          userHome: home,
          workspace,
          sessionId: "e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0",
          text: "Hi.",
          binary: { path: fake, version: "0.0.0" },
        }),
        name,
      ).rejects.toThrow(
        /^agy --conversation e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0 exited 3: gateway down$/,
      );
    }
  });
});

// The continuous run is one process on the conversation, started where the home lacks it, fed each turn as a
// stream-json user event and answered by a result event, the other events passing (measured on 1.6.7 inside the
// fence); its input's end lets it exit; a result that is no success ends the run by name before the next turn.
test("continuous starts the conversation where the home lacks it, drives one stream-json process with a user event per turn past the other events, closes on the input's end, and refuses a turn whose result is not a success", async () => {
  await withScratch(async (dir) => {
    const fake = join(dir, "agy");
    const log = join(dir, "log.txt");
    // A stand-in agy: its arguments on the log's first line, each stdin line after, and a marker once its input
    // ends; an assistant event, then a result event per line, the one naming `fail` an error object.
    writeFileSync(
      fake,
      [
        "#!/bin/sh",
        `printf '%s\\n' "$*" > ${JSON.stringify(log)}`,
        "while IFS= read -r line; do",
        `  printf '%s\\n' "$line" >> ${JSON.stringify(log)}`,
        '  echo \'{"event":"assistant","message":{"content":"Hello back."}}\'',
        '  case "$line" in',
        '    *object*) echo \'{"event":"result","result":{"status":"ERROR","error":{"code":42}}}\';;',
        '    *string*) echo \'{"event":"result","result":{"status":"ERROR","error":"gateway down"}}\';;',
        '    *silent*) echo \'{"event":"result","result":{"status":"ERROR"}}\';;',
        '    *) echo \'{"event":"result","result":{"status":"SUCCESS"}}\';;',
        "  esac",
        "done",
        `printf 'EOF\\n' >> ${JSON.stringify(log)}`,
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const home = join(dir, "home");
    const workspace = join(dir, "workspace");
    mkdirSync(workspace);
    const sessionId = "c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0";
    const input = {
      binary: { path: fake, version: "0.0.0" },
      home,
      userHome: home,
      workspace,
      sessionId,
    };

    // The measured argument sequence, spelled out: both stream switches, the permission switch, the conversation.
    const args = `--input-format stream-json --output-format stream-json --dangerously-skip-permissions --conversation ${sessionId}`;
    const driven = await continuous(input);
    try {
      expect(existsSync(locate(home, sessionId))).toBe(true);
      await driven.turn("Hello.");
      await driven.turn("Again.");
      await driven.close();
      // Read once close resolved and before kill: the marker after the loop stands only where the input's end let
      // the loop finish and the process exit on its own.
      expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([
        args,
        ...["Hello.", "Again."].map((content) =>
          JSON.stringify({ event: "user", message: { content } }),
        ),
        "EOF",
      ]);
    } finally {
      await driven.kill();
    }
    expect(continuousArgs(sessionId).join(" ")).toBe(args);

    // A failed turn names the status and the error as agy gave it: a string as it is, any other value as JSON,
    // none at all where agy gave none.
    for (const [turn, detail] of [
      ["fail as object", ': {"code":42}'],
      ["fail as string", ": gateway down"],
      ["fail silent", ""],
    ] as const) {
      const failing = await continuous(input);
      try {
        await expect(failing.turn(turn), turn).rejects.toThrow(
          new RegExp(
            `${escapeRegExp(`agy --conversation ${sessionId} ended a turn with status ERROR${detail}`)}$`,
          ),
        );
      } finally {
        await failing.kill();
      }
    }
  });
});
