// The example's script with one leaf of its own: a `metadata.user_id` minted at every call, as a harness mints a
// request id at the turn, which the example's derive cannot foresee. The build test runs it as the binary of an
// example whose grammar owns the id and whose derive mints one too, so the two probe runs vary in that leaf and
// the writer's suite, run once, differs from the derive there: both of the build's comparison paths are held to
// the leaves the runs measured.

import { randomUUID } from "node:crypto";
import { main } from "../../../src/harnesses/example/launch/script.ts";
import type { JsonObject } from "../../../src/shared/json.ts";

const post = globalThis.fetch;

globalThis.fetch = ((input, init) => {
  if (typeof init?.body !== "string") return post(input, init);

  const body = JSON.parse(init.body) as JsonObject;
  const minted = { ...body, metadata: { user_id: randomUUID() } };

  return post(input, { ...init, body: JSON.stringify(minted) });
}) as typeof fetch;

await main(process.argv.slice(2), process.env, process.cwd());
