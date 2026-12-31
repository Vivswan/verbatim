// Every run of the settings stage must start from the laid state, in every scope alike: a run's own traces in the
// sandbox (a session file, a directory named by a laid value) would otherwise read as the next candidate's effect
// in every reading after the first run that wrote. A root put back short of what was laid, a trace left behind, or
// a kept copy left in the temp directory would each drift under every other test.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { outputFileSync } from "fs-extra/esm";
import { laidState } from "../../../../src/profile/settings/measure/laid.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { tmpdirScope } from "../../../helpers/host/env.ts";

setDefaultTimeout(STORE_CAP);

// Everything under `dir`, by its path under it, sorted.
function listing(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[]).sort();
}

test("restore puts each root back as laid: a directory and a file a run made are gone, a file it changed or removed is back; disposing removes the kept copy", () => {
  using temp = tmpdirScope("verbatim-laid-test-");
  const home = join(temp.path, "home");
  const tree = join(temp.path, "tree");
  outputFileSync(join(home, ".harness", "settings.json"), "{}");
  outputFileSync(join(tree, "AGENTS.md"), "laid");
  const laid = { home: listing(home), tree: listing(tree) };

  const state = laidState([home, tree]);
  expect(temp.leftovers().filter((name) => name.startsWith("verbatim-laid-"))).toHaveLength(1);
  // What a run leaves: a directory named by a laid value, a session, a file changed, a file removed.
  mkdirSync(join(tree, "__verbatim_a1__"));
  outputFileSync(join(home, ".harness", "sessions", "one.json"), "{}");
  writeFileSync(join(tree, "AGENTS.md"), "changed");
  rmSync(join(home, ".harness", "settings.json"));

  state.restore();
  expect({ home: listing(home), tree: listing(tree) }).toEqual(laid);
  expect(readFileSync(join(tree, "AGENTS.md"), "utf8")).toBe("laid");
  // A second run's traces go the same way: the copy is kept, not consumed.
  mkdirSync(join(tree, "__verbatim_a2__"));
  state.restore();
  expect(listing(tree)).toEqual(laid.tree);

  state[Symbol.dispose]();
  expect(temp.leftovers()).toEqual(["home", "tree"]);
});
