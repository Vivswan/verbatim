// `binary` must report an absent agy as absent; `fetch` must install only the one version the manifest names,
// and only bytes the manifest's digest vouches for; and a turn whose output is not one JSON result must refuse
// without echoing it. The installed binary itself, env, resume, and compaction included, is the end-to-end
// tier's, where the fence proves the gateway variables point agy at the recorder.
import { expect, test } from "bun:test";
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
import {
  binaryOn,
  fetchRelease,
  latestRelease,
  launch,
} from "../../../../src/harnesses/antigravity/launch/launch.ts";
import { tarballOf } from "../../../helpers/host/npm.ts";
import { withScratch } from "../harness/shared.ts";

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

test("env names HOME as the one home beside the gateway variables, and refuses a placement with two homes", async () => {
  const input = {
    home: "/tmp/example-home",
    osHome: "/tmp/example-home/",
    workspace: "/tmp/example-work",
    recorderUrl: "http://127.0.0.1:4242",
    model: "probe-model",
    sessionId: "e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0",
  };

  expect(await launch.env(input)).toMatchObject({
    HOME: "/tmp/example-home",
    AGY_LLM_GATEWAY_URL: "http://127.0.0.1:4242",
    AGY_LLM_GATEWAY_MODELS: "probe-model",
  });
  await expect(launch.env({ ...input, osHome: "/tmp/example-other" })).rejects.toThrow(
    "the harness home must be the OS home",
  );
});

test("a resume whose harness home is not its OS home is refused by name before the store is written or the binary runs", async () => {
  await withScratch(async (dir) => {
    const home = join(dir, "home");

    await expect(
      launch.resume({
        home,
        osHome: join(dir, "other"),
        workspace: dir,
        sessionId: "e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0",
        text: "Hi.",
        binary: { path: join(dir, "no-such-agy"), version: "0.0.0" },
      }),
    ).rejects.toThrow("the harness home must be the OS home");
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
      osHome: home,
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
        osHome: home,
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
