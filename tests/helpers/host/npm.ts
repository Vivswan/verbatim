// What the fetch tests share: a registry on loopback that serves hand-authored tarballs, named to the launchers
// through VERBATIM_NPM_REGISTRY for the call, a platform package laid out by hand, and the one sequence a
// standalone binary's launch shows against it.
import { expect } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { outputFileSync } from "fs-extra/esm";
import { create } from "tar";
import type { NpmLaunch } from "../../../src/harnesses/contract/harness/launch.ts";
import {
  type HarnessRef,
  printHarnessRef,
} from "../../../src/harnesses/contract/records/records.ts";
import { NPM_REGISTRY_VARIABLE } from "../../../src/shared/npm.ts";
import { withVariable } from "./env.ts";

/** A stand-in binary inside a platform package: its path under `package/`, and its shell script after the shebang. */
export interface Stub {
  readonly at: string;
  readonly script: string;
}

/** The gzipped tarball of `names` under `root`, as a registry serves one; an entry is named as tar packs it. */
export function tarballOf(root: string, names: readonly string[]): Promise<Blob> {
  return new Response(create({ gzip: true, cwd: root }, [...names])).blob();
}

/**
 * A platform package as a registry serves one, built under `dir`: `package/package.json`, and the stand-in script
 * at `stub.at` under `package/` when one is given, without the executable bit, which the fetch is to set.
 */
export function platformPackage(dir: string, stub?: Stub): Promise<Blob> {
  const root = join(dir, "tarball");
  outputFileSync(join(root, "package", "package.json"), "{}\n");
  if (stub !== undefined) {
    outputFileSync(join(root, "package", stub.at), `#!/bin/sh\n${stub.script}\n`, { mode: 0o644 });
  }

  return tarballOf(root, ["package"]);
}

/**
 * Serves `routes` on loopback as the registry while `run` runs: each listed path answers with its body, or with the
 * response its function makes, any other with 404, and `requested` is every path asked, in order.
 */
export async function withRegistry<T>(
  routes: Readonly<Record<string, Blob | string | (() => Response)>>,
  run: (requested: string[]) => Promise<T>,
): Promise<T> {
  const requested: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      requested.push(pathname);
      const body = routes[pathname];
      if (body === undefined) return new Response("not found", { status: 404 });

      return typeof body === "function" ? body() : new Response(body);
    },
  });
  try {
    return await withVariable(NPM_REGISTRY_VARIABLE, `http://127.0.0.1:${server.port}`, () =>
      run(requested),
    );
  } finally {
    await server.stop(true);
  }
}

/** What a harness's test gives the sequence: the tag route, the tarball route and its tarball, the version both name, the binary's name. */
export interface Published {
  readonly latestPath: string;
  readonly tarballPath: string;
  readonly tarball: Blob;
  readonly version: string;
  readonly binary: string;
}

/**
 * The sequence a standalone npm-published binary's launch shows: `latest` answers the tag route, `fetch` at that
 * version asks for the tarball and nothing else, leaves the binary alone at the top of `into`, and `binary` with
 * the folder on PATH finds the same.
 */
export async function expectFetchedAtTop(
  launch: NpmLaunch,
  published: Published,
  into: string,
): Promise<void> {
  const routes = {
    [published.latestPath]: JSON.stringify({ version: published.version }),
    [published.tarballPath]: published.tarball,
  };
  await withRegistry(routes, async (requested) => {
    const version = await launch.latest();
    const fetched = await launch.fetch(version, into);

    expect(version).toBe(published.version);
    expect(fetched).toEqual({ path: join(into, published.binary), version: published.version });
    expect(requested).toEqual([published.latestPath, published.tarballPath]);
    expect(readdirSync(into)).toEqual([published.binary]);
    expect(await withVariable("PATH", into, () => launch.binary())).toEqual(fetched);
  });
}

/** A registry root on loopback where nothing listens, so a fetch against it is refused at once: a port taken and given back. */
export async function unreachableRegistry(): Promise<string> {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const { port } = server;
  await server.stop(true);

  return `http://127.0.0.1:${port}`;
}

/**
 * The refusal `binaryFor` throws when the registry refuses the fetch of `ref`, whole: the connection error's own
 * words stand in, and the hint spells the bare name, as it does for a reference at the plug-in's current line.
 */
export function unfetchedBinary(ref: HarnessRef): RegExp {
  return new RegExp(
    `^the ${RegExp.escape(printHarnessRef(ref))} binary could not be fetched: .*ECONNREFUSED.*; \`verbatim profile build ${RegExp.escape(ref.name)} --rebuild\` fetches it ahead of the next run$`,
  );
}
