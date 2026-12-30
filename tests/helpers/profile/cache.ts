// A profile cache of one test's own, for a test that plants a profile: the api reads the cache root from the process
// environment at each call, and a test cut short at bun's timeout keeps running after the next test starts, so a
// plant in the run's cache once stood for the next test too. A plant through `root` goes with the scope.
import { type CacheRoot, cacheRoot } from "../../../src/profile/store/records.ts";
import { folderScope } from "../host/env.ts";

/** XDG_CACHE_HOME pointed at a fresh folder until the scope ends; `root` is the profile cache under it. */
export interface CacheScope extends Disposable {
  readonly root: CacheRoot;
}

/** An empty profile cache of the test's own, the one the api reads until the scope ends, removed with it. */
export function cacheScope(): CacheScope {
  const folder = folderScope("XDG_CACHE_HOME", "verbatim-cache-");

  return {
    root: cacheRoot({ XDG_CACHE_HOME: folder.path }),
    [Symbol.dispose]: () => folder[Symbol.dispose](),
  };
}
