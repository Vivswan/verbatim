// The helpers a reader applies to a path without asking this host, pinned where node's own behaviour is the point.
import { expect, setDefaultTimeout, test } from "bun:test";
import { sep } from "node:path";
import { mapValues } from "es-toolkit";
import {
  ancestorDirectories,
  beside,
  hasLastComponent,
  rebased,
  within,
} from "../../src/shared/paths.ts";
import { STORE_CAP } from "../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

// beside keeps the directory as spelled: a `..` after a linked directory must reach the kernel for it to walk, where
// join collapses it lexically into another directory; a bare name and a name at the root have a sibling too.
test.each([
  ["/a/linked/../out/run.atif.jsonl", "/a/linked/../out/blobs/x"],
  ["run.atif.jsonl", "blobs/x"],
  ["/run.atif.jsonl", "/blobs/x"],
])("beside lands a sibling of %s in the directory as spelled", (document, sibling) => {
  expect(beside(document, "blobs/x")).toBe(sibling);
});

// The writer's own tests refuse `out/.` and `out/..` under a matcher that takes the missing-name refusal and the
// directory refusal alike, so the spellings are told apart here: nothing, the root, and a dot segment name no entry,
// and a name that begins with dots is a name, not a dot segment.
test("hasLastComponent reads an empty path, the root, and a dot segment as no name, and a name of leading dots as a name", () => {
  const spellings = {
    "": false,
    "/": false,
    ".": false,
    "..": false,
    "a/.": false,
    "a/..": false,
    "..x": true,
  };

  expect(mapValues(spellings, (_, path) => hasLastComponent(path))).toEqual(spellings);
});

// The ancestor chain ends at the stop, inclusive, or at the filesystem root, and a stop off the chain is refused
// where the library's walk would run to the root.
test("ancestorDirectories walks to the stop or to the root and refuses a stop off the chain", () => {
  const repo = "/scratch/repo";
  const workspace = "/scratch/repo/workspace";

  expect(ancestorDirectories(workspace, repo)).toEqual([workspace, repo]);
  const unstopped = ancestorDirectories(workspace);
  expect(unstopped[0]).toBe(workspace);
  expect(unstopped.at(-1)).toBe(sep);
  expect(() => ancestorDirectories(repo, workspace)).toThrow(
    `${workspace} is not ${repo} or a directory above it`,
  );
});

test("within holds for the ancestor itself and what sits under it, never a sibling sharing a prefix, and the root holds every absolute path; rebased moves what within holds and leaves the rest", () => {
  expect(within("/a/b", "/a/b")).toBe(true);
  expect(within("/a/b", "/a/b/c")).toBe(true);
  expect(within("/a/b", "/a/bc")).toBe(false);
  expect(within("/", "/a")).toBe(true);
  expect(rebased("/a/b/c", "/a/b", "/x")).toBe("/x/c");
  expect(rebased("/a/bc", "/a/b", "/x")).toBe("/a/bc");
});
