// The example's script with one leaf of its own: a `metadata.user_id` minted at every call, as a harness mints a
// request id at the turn, which the example's derive cannot foresee. The build test runs it as the binary of an
// example whose grammar owns the id and whose derive mints one too, so the two probe runs vary in that leaf and
// the writer's suite, run once, differs from the derive there: both of the build's comparison paths are held to
// the leaves the runs measured.

import { randomUUID } from "node:crypto";
import { runPatched } from "./patched_example.ts";

await runPatched((body) => ({ ...body, metadata: { user_id: randomUUID() } }));
