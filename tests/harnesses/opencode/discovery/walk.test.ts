// The walk the opencode discovery reads the fence's view through (src/harnesses/opencode/discovery/walk.ts) places
// every path as the kernel does: over a corpus of links, dots and slashes under a root reached plainly and through a
// link, its answer is realpath's or the kernel's refusal; over a lookup of a caller's own, a bind's place answers
// before the host is read, a link's target is walked name by name from its real holder, and a loop ends the walk
// as the kernel's limit does. The NUL row is the kernel's refusal of the name; the walk takes split names only.

import { expect, setDefaultTimeout, test } from "bun:test";
import {
  closeSync,
  mkdirSync,
  mkdtempDisposableSync,
  openSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, sep } from "node:path";
import { type StepEntry, walkPath } from "../../../../src/harnesses/opencode/discovery/walk.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

// The rows lay small trees and ask the kernel beside the walk.
setDefaultTimeout(STORE_CAP);

// `{root}` and `{ws}` stand for the corpus root and the workspace, so absolute paths can be asked too.
const ASKED: readonly string[] = [
  "regular.txt",
  "./regular.txt",
  "dir",
  "dir/",
  "dir/inner.txt",
  "dir/./inner.txt",
  "dir//inner.txt",
  "dir/..",
  "regular.txt/",
  "regular.txt/../regular.txt",
  "regular.txt/missing.txt",
  "missing.txt",
  "missing/",
  "missing/../regular.txt",
  "dir/missing.txt",
  "sub/dirlink/../secret.txt",
  "sub/dirlink/../missing-outside.txt",
  "sub/dirlink/../back/inner.txt",
  "sub/via-target",
  "sub/back-link",
  "sub/secret.txt",
  "tolink/../regular.txt",
  "tolink/inner.txt",
  "link-out",
  "loop1",
  "loop1/missing.txt",
  "dangling-in",
  "dangling-out",
  "abs-root/outside/secret.txt",
  "abs-root/ws/regular.txt",
  "../outside/secret.txt",
  "{root}/outside/secret.txt",
  "{ws}/regular.txt",
  "{ws}",
  ".",
  "..",
  "/../../{ws}/regular.txt",
  "filelink/",
  "tolink/",
  "rel-to-abs/ws/regular.txt",
  "bad\0name.txt",
];

// Chains of links to regular.txt, by length; the kernel's limit is where the walk's must be. Under a link to the
// workspace the kernel counts that link as a hop too, so these run under the workspace itself.
const CHAINS: readonly number[] = [39, 40, 41];

// The corpus: a workspace with a decoy, a sibling directory outside it, and every kind of link between them.

function corpus(root: string): string {
  const ws = join(root, "ws");
  const outside = join(root, "outside");
  for (const dir of [ws, join(ws, "dir"), join(ws, "sub"), outside, join(outside, "inner")]) {
    mkdirSync(dir);
  }
  writeFileSync(join(ws, "regular.txt"), "regular\n");
  writeFileSync(join(ws, "dir", "inner.txt"), "inner\n");
  writeFileSync(join(ws, "sub", "secret.txt"), "decoy\n");
  writeFileSync(join(outside, "secret.txt"), "secret\n");
  symlinkSync("../../outside/inner", join(ws, "sub", "dirlink"));
  symlinkSync("dirlink/../secret.txt", join(ws, "sub", "via-target"));
  symlinkSync("dirlink/../../ws/regular.txt", join(ws, "sub", "back-link"));
  symlinkSync("../ws/dir", join(outside, "back"));
  symlinkSync("dir", join(ws, "tolink"));
  symlinkSync(join(outside, "secret.txt"), join(ws, "link-out"));
  symlinkSync("loop2", join(ws, "loop1"));
  symlinkSync("loop1", join(ws, "loop2"));
  symlinkSync("missing-in.txt", join(ws, "dangling-in"));
  symlinkSync(join(root, "missing-out.txt"), join(ws, "dangling-out"));
  symlinkSync(root, join(ws, "abs-root"));
  symlinkSync(ws, join(root, "wslink"));
  symlinkSync("regular.txt", join(ws, "filelink"));
  symlinkSync("abs-root", join(ws, "rel-to-abs"));
  symlinkSync("regular.txt", join(ws, "hop-1"));
  for (let length = 2; length <= Math.max(...CHAINS); length += 1) {
    symlinkSync(`hop-${length - 1}`, join(ws, `hop-${length}`));
  }

  return ws;
}

// Where the kernel places `text`: the real path when it resolves; else where a create through it lands, undone at
// once; else nothing. The text is never normalized here, so the kernel sees the dots and slashes as asked.

// Where the kernel places `text`: the real path when it resolves; else where a create through it lands, undone at
// once; else nothing. The text is never normalized here, so the kernel sees the dots and slashes as asked.
function kernelPlaces(text: string): string | undefined {
  try {
    return realpathSync.native(text);
  } catch {
    // Not a path that resolves as it is; the create below asks where it would land.
  }

  try {
    closeSync(openSync(text, "w"));
  } catch {
    return undefined;
  }

  const created = realpathSync.native(text);
  unlinkSync(created);

  return created;
}

// The walk a caller's view reads through is the one the host's paths are placed by: over the corpus it places
// every path as the kernel does, and over a lookup of the caller's own a bind's place answers before the host is
// read, a link's target is walked name by name from its real holder, and a loop ends it as the kernel's limit does.
// The NUL row is the kernel's refusal of the name, which realInside's test holds; the walk takes split names only.
const WALKED: readonly string[] = ASKED.filter((asked) => !asked.includes("\0"));

for (const via of ["ws", "wslink"] as const) {
  test.each(WALKED)(
    `asked %j under the ${via} root, walkPath places it as the kernel does`,
    (asked) => {
      using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-walk-test-"));
      const ws = corpus(scratch.path);
      const root = via === "ws" ? ws : join(scratch.path, "wslink");
      const path = asked.replace("{root}", scratch.path).replace("{ws}", ws);
      const text = isAbsolute(path) ? path : `${root}${sep}${path}`;

      const walked = walkPath(text);
      const placed = walked.ok && walked.completed ? walked.real : undefined;
      expect(placed).toBe(kernelPlaces(text));
    },
  );
}

test("walkPath over a caller's lookup: a bind answers at its place before any link there, a link's target is walked from its holder with its dot-dots, and a loop or a missing name ends the walk as the kernel's does", () => {
  const tree = new Map<string, StepEntry>([
    ["/host", "directory"],
    ["/host/link", { link: "/elsewhere" }],
    ["/host/link/app", "directory"],
    ["/host/link/app/skills", { link: "pack/../sk" }],
    ["/host/link/app/pack", "directory"],
    ["/host/link/app/sk", "directory"],
    ["/host/link/app/sk/SKILL.md", "file"],
    ["/host/loop-a", { link: "loop-b" }],
    ["/host/loop-b", { link: "loop-a" }],
    ["/host/gone", { link: "../none/../host" }],
  ]);
  const lookup = (dir: string, name: string): StepEntry => {
    if (name === "." || name === "..")
      return tree.get(dir) === undefined && dir !== "/" ? "missing" : "directory";

    return tree.get(dir === "/" ? `/${name}` : `${dir}/${name}`) ?? "missing";
  };

  // The lookup answers "directory" at the bind's own place, so the link at /host/link on the host is never read.
  const bound = (dir: string, name: string): StepEntry =>
    dir === "/host" && name === "link" ? "directory" : lookup(dir, name);
  expect(walkPath("/host/link/app/skills/SKILL.md", bound)).toEqual({
    ok: true,
    real: "/host/link/app/sk/SKILL.md",
    kind: "file",
    completed: true,
  });
  expect(walkPath("/host/link/app", lookup)).toMatchObject({
    ok: true,
    kind: "dangling",
    completed: false,
  });
  expect(walkPath("/host/loop-a", lookup)).toEqual({ ok: false, reason: "loop" });
  expect(walkPath("/host/gone/x", lookup)).toMatchObject({ ok: true, completed: false });
  expect(walkPath("/host/link", lookup, false)).toMatchObject({
    ok: true,
    kind: "symlink",
    real: "/host/link",
  });
});
