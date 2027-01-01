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
import { harness } from "../../../../src/harnesses/antigravity/harness/harness.ts";
import {
  binaryOn,
  fetchRelease,
  latestRelease,
  launch,
  QUIET_VARIABLES,
} from "../../../../src/harnesses/antigravity/launch/launch.ts";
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
// the request path reads the profile under the asked string (building it on a cache miss, a label as given),
// resolves a label to its id through that profile's labels (`modelUnder`), and derives or launches under the id.
test("env names HOME as the one home beside the gateway variables, the recorder's base as given since it ends in /v1, asks for every string as given, a label included, and refuses a placement with two homes", async () => {
  const input = {
    home: "/tmp/example-home",
    userHome: "/tmp/example-home/",
    workspace: "/tmp/example-work",
    endpoint: RECORDER,
    window: undefined,
    tempDir: "/tmp/example-temp",
    runtimeDir: "/tmp/example-runtime",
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

test("agy output that is not one JSON result refuses by name without echoing it, and a failed exit by its code and stderr's first line", async () => {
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

    await expect(run).rejects.toThrow("printed no JSON result");
    await expect(run).rejects.not.toThrow("Updating");

    // stderr's first non-blank line alone is the diagnostic: the rest of stderr and all of stdout stay out of it.
    writeFileSync(
      fake,
      "#!/bin/sh\necho 'not json'\necho 'gateway down' >&2\necho 'token secret' >&2\nexit 3\n",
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
    ).rejects.toThrow(
      /^agy --conversation e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0 exited 3: gateway down$/,
    );
  });
});
