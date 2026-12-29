// The tag route three plug-ins settle `latest` through: the registry's package route, asked with a scoped name's
// separator percent-encoded, and an answer without a version refused before `fetch` is handed a tarball named by
// nothing.
import { expect, test } from "bun:test";
import { latestVersion } from "../../src/shared/npm.ts";

const ANSWERS: Readonly<Record<string, unknown>> = {
  "/@scope%2Fname/latest": { version: "9.9.9" },
  "/plain/latest": { version: "1.2.3" },
  "/@scope%2Fempty/latest": { name: "@scope/empty" },
  "/@scope%2Fblank/latest": { version: "" },
  "/@scope%2Fbare/latest": "9.9.9",
};

async function withRegistry<T>(run: (registry: string, asked: string[]) => Promise<T>): Promise<T> {
  const asked: string[] = [];
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      asked.push(pathname);
      const answer = ANSWERS[pathname];

      return answer === undefined
        ? new Response("not found", { status: 404 })
        : Response.json(answer);
    },
  });

  return await run(server.url.origin, asked);
}

test("the tag's version is read at the package route, a scoped name's separator percent-encoded and a plain name as it is", async () => {
  await withRegistry(async (registry, asked) => {
    expect(await latestVersion(registry, "@scope/name")).toBe("9.9.9");
    expect(await latestVersion(registry, "plain")).toBe("1.2.3");
    expect(asked).toEqual(["/@scope%2Fname/latest", "/plain/latest"]);
  });
});

test.each([
  ["a package the registry lacks", "@scope/missing", "answered 404"],
  ["an answer without a version", "@scope/empty", "names no version"],
  ["an answer whose version is blank", "@scope/blank", "names no version"],
  ["an answer that is no record", "@scope/bare", "names no version"],
])("%s is refused naming the route asked", async (_name, pkg, why) => {
  await withRegistry(async (registry) => {
    await expect(latestVersion(registry, pkg)).rejects.toThrow(
      `${registry}/${pkg.replace("/", "%2F")}/latest ${why}`,
    );
  });
});
