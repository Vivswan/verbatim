// A laid tree read as the harness meets it inside the fence: each laid kind stands in the view by its kind, a link
// resolves to what was laid beside it and reaches nothing where its target is missing or past the tree, a copy
// reads from its host file until a write or a removal takes its place, and a listing comes in UTF-8 byte order.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { Laid } from "../../../src/sandbox/process/records.ts";
import {
  viewCanonical,
  viewEntries,
  viewFile,
  viewKind,
  viewMkdir,
  viewOf,
  viewRemove,
  viewWrite,
} from "../../../src/sandbox/view/view.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

// U+10000 is the surrogate pair D800 DC00 and the bytes F0 90 80 80; U+FF5E is the code unit FF5E and the bytes
// EF BD 9E. JS's code unit order puts the pair first, the byte order puts it last, so a listing of the two tells
// which order the view keeps.
const ASTRAL = "\u{10000}";
const BMP = "\uFF5E";

// A skills directory of laid entries: one skill of a written file and a copied file, an alias link to it, an empty
// directory, two directories named past ASCII, and the two links the view resolves to nothing: one whose target
// is missing, and one whose `..` climbs past the tree, which a placement never lays and the view's mount refuses.
const LAID: readonly Laid[] = [
  { root: "home", path: "skills/one", kind: "directory" },
  {
    root: "home",
    path: "skills/one/SKILL.md",
    kind: "file",
    bytes: new TextEncoder().encode("# one\n"),
    mode: 0o644,
  },
  { root: "home", path: "skills/one/notes.md", kind: "copy", from: "/host/notes.md", mode: 0o644 },
  { root: "home", path: "skills/alias", kind: "link", link: "one" },
  { root: "home", path: "skills/empty", kind: "directory" },
  { root: "home", path: `skills/${ASTRAL}`, kind: "directory" },
  { root: "home", path: `skills/${BMP}`, kind: "directory" },
  { root: "home", path: "skills/dangling", kind: "link", link: "nowhere" },
  { root: "home", path: "skills/outside", kind: "link", link: "../.." },
];

test("each laid kind stands in the view by its kind, the link itself or what it reaches", () => {
  const view = viewOf("/home/user/.codex/skills", LAID);

  expect(view.named).toBe("/home/user/.codex/skills");
  expect(viewKind(view, "skills/one", false)).toBe("directory");
  expect(viewKind(view, "skills/one/SKILL.md", false)).toBe("file");
  expect(viewKind(view, "skills/one/notes.md", false)).toBe("file");
  expect(viewKind(view, "skills/alias", false)).toBe("link");
  expect(viewKind(view, "skills/alias", true)).toBe("directory");
  expect(viewKind(view, "skills/dangling", false)).toBe("link");
  expect(viewKind(view, "skills/dangling", true)).toBeUndefined();
  expect(viewKind(view, "skills/missing", true)).toBeUndefined();
  expect(viewKind(view, "skills/one/SKILL.md/under", true)).toBeUndefined();
});

test("a link resolves to the laid path beside it, and to nothing where its target is missing or past the tree", () => {
  const view = viewOf("/home/user/.codex/skills", LAID);

  expect(viewCanonical(view, "skills/alias/SKILL.md")).toBe("skills/one/SKILL.md");
  expect(viewCanonical(view, "skills/dangling")).toBeUndefined();
  expect(viewCanonical(view, "skills/outside")).toBeUndefined();
  expect(viewCanonical(view, "skills/missing")).toBeUndefined();
});

test("a file reads as its text or its host source, through a link, and a directory reads as no file", () => {
  const view = viewOf("/home/user/.codex/skills", LAID);

  expect(viewFile(view, "skills/alias/SKILL.md")).toEqual({ kind: "text", text: "# one\n" });
  expect(viewFile(view, "skills/one/notes.md")).toEqual({ kind: "host", from: "/host/notes.md" });
  expect(viewFile(view, "skills/one")).toBeUndefined();
});

test("a listing comes in UTF-8 byte order with each entry's own kind, and none where no directory stands", () => {
  const view = viewOf("/home/user/.codex/skills", LAID);

  expect(viewEntries(view, "skills")).toEqual([
    ["alias", "link"],
    ["dangling", "link"],
    ["empty", "directory"],
    ["one", "directory"],
    ["outside", "link"],
    [BMP, "directory"],
    [ASTRAL, "directory"],
  ]);
  expect(viewEntries(view, "skills/alias")).toEqual([
    ["SKILL.md", "file"],
    ["notes.md", "file"],
  ]);
  expect(viewEntries(view, "skills/one/SKILL.md")).toEqual([]);
});

test("a write over a copy drops its host source", () => {
  const view = viewOf("/home/user/.codex/skills", LAID);
  expect(view.sources.size).toBe(1);

  viewWrite(view, "skills/one/notes.md", "written\n");
  expect(viewFile(view, "skills/one/notes.md")).toEqual({ kind: "text", text: "written\n" });
  expect(view.sources.size).toBe(0);
});

test("a removed link keeps its target; a directory removed whole drops the host sources under it", () => {
  const view = viewOf("/home/user/.codex/skills", LAID);
  expect(view.sources.size).toBe(1);

  viewRemove(view, "skills/alias");
  expect(viewKind(view, "skills/alias", false)).toBeUndefined();
  expect(viewKind(view, "skills/one", false)).toBe("directory");
  expect(view.sources.size).toBe(1);

  viewRemove(view, "skills/one");
  expect(viewKind(view, "skills/one", false)).toBeUndefined();
  expect(view.sources.size).toBe(0);
});

test("a directory is made with the directories on the way, and a write makes its own", () => {
  const view = viewOf("/home/user/.codex/skills", []);

  expect(viewKind(view, "", true)).toBeUndefined();
  viewMkdir(view, "skills/two/deep");
  expect(viewKind(view, "skills/two", false)).toBe("directory");
  expect(viewKind(view, "skills/two/deep", false)).toBe("directory");

  viewWrite(view, "skills/three/SKILL.md", "# three\n");
  expect(viewFile(view, "skills/three/SKILL.md")).toEqual({ kind: "text", text: "# three\n" });
  expect(viewEntries(view, "skills")).toEqual([
    ["three", "directory"],
    ["two", "directory"],
  ]);
});
