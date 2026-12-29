// A profile with an open gap served as derived-exact would hand out a request that differs from the harness's own,
// which is the one thing the tool promises not to do. The two profile types make that pair unrepresentable and
// `profileOf` is the one place the shape is chosen. The two refused pairings are exported constants typed as the
// whole union, so a widened discriminant is caught too: the typecheck is their test. The cache layout is user-facing
// (the README names it, and `prefetch --keep` leaves files in it), so the paths are pinned where they leave the
// program, under a root only `cacheRoot` can make.
import { expect, test } from "bun:test";
import {
  cacheRoot,
  type ExactProfile,
  type Gap,
  type Gaps,
  type InexactProfile,
  keptDir,
  type Profile,
  type ProfileFields,
  printUnstableRow,
  profileOf,
  profilePath,
} from "../../../src/profile/store/records.ts";

const HARNESS = { name: "example", version: "0.1.0" };
const FIELDS: ProfileFields = {
  harness: HARNESS,
  binary: "/opt/example/bin/example",
  os: "linux",
  built_at: "2026-01-01T00:00:00Z",
  probe_digest: "sha256:0",
  fence: "none",
  prompt: { text: "You work in {cwd}.", slots: ["cwd"], unstable: [] },
  tools: [],
  wrapping: {
    first_turn_prefix: [],
    first_turn_suffix: [],
    tool_result: { prefix: "", suffix: "" },
    compaction_prompt: "Summarize the conversation.",
  },
  request: { turn: { model: "example-model", messages: [] }, compact: null },
  exemplars: {},
  side_calls: [],
  unstable_leaves: [],
  sessions: { turn: "session-fixture", compact: null },
};
const CLOSED: Gaps<readonly []> = {
  slots: [],
  unstable: [],
  open: [],
  unverified: [],
  settled: [],
};
const OPEN: Gaps<readonly [Gap]> = {
  ...CLOSED,
  open: [{ kind: "first-turn block", note: "a block the derived path does not reproduce" }],
};
const EXACT: ExactProfile = { ...FIELDS, derived_exact: true, gaps: CLOSED };
const INEXACT: InexactProfile = { ...FIELDS, derived_exact: false, gaps: OPEN };
// @ts-expect-error an open row beside derived_exact: true has no profile type
export const OPEN_EXACT: Profile = { ...FIELDS, derived_exact: true, gaps: OPEN };
// @ts-expect-error an empty open list beside derived_exact: false has no profile type
export const CLOSED_INEXACT: Profile = { ...FIELDS, derived_exact: false, gaps: CLOSED };
const CACHE_ROOTS = [
  [{ HOME: "/home/user", XDG_CACHE_HOME: "/cache" }, "/cache/verbatim"],
  [{ HOME: "/home/user" }, "/home/user/.cache/verbatim"],
  [{ HOME: "/home/user", XDG_CACHE_HOME: "" }, "/home/user/.cache/verbatim"],
  [{ HOME: "/home/user", XDG_CACHE_HOME: "cache" }, "/home/user/.cache/verbatim"],
] as const;
const NO_CACHE_ROOT = [
  {},
  { HOME: "" },
  { HOME: "home" },
  { HOME: "home", XDG_CACHE_HOME: "cache" },
];

test("profileOf takes the shape from the open list, so derived_exact never sits beside an open row", () => {
  expect(profileOf(FIELDS, CLOSED)).toEqual(EXACT);
  expect(profileOf(FIELDS, OPEN)).toEqual(INEXACT);
});

test("the profile file and the kept dir sit in the documented layout, under a root only cacheRoot makes", () => {
  const root = cacheRoot({ XDG_CACHE_HOME: "/cache" });

  expect(profilePath(root, HARNESS)).toBe("/cache/verbatim/profiles/example@0.1.0.json");
  expect(keptDir(root, HARNESS)).toBe("/cache/verbatim/kept/example@0.1.0");
  // @ts-expect-error a bare string is not a CacheRoot, so no caller can hand the path functions a relative root
  expect(profilePath("/cache/verbatim", HARNESS)).toBe(profilePath(root, HARNESS));
  // @ts-expect-error the same for the kept dir
  expect(keptDir("/cache/verbatim", HARNESS)).toBe(keptDir(root, HARNESS));
});

test.each(CACHE_ROOTS)("cacheRoot(%j) is %s: a variable counts only when absolute", (env, root) => {
  expect<string>(cacheRoot(env)).toBe(root);
});

test.each(NO_CACHE_ROOT)(
  "cacheRoot(%j) refuses rather than placing the cache under the cwd",
  (env) => {
    expect(() => cacheRoot(env)).toThrow("no cache root");
  },
);

// The printed row is what `profile show` and the GAPS.md verdicts quote: a span by its place and excerpt, an
// insertion by its place alone, since it quotes nothing.
test("an unstable row prints as its place and quoted excerpt, an insertion as its place alone", () => {
  expect(
    printUnstableRow({
      kind: "uuid",
      where: "prompt",
      span: { start: 8, end: 44 },
      excerpt: "an id",
    }),
  ).toBe('prompt[8:44] "an id"');
  expect(
    printUnstableRow({
      kind: "mark",
      where: "bare user turn 1: input[0].content",
      span: { start: 5, end: 5 },
      excerpt: "",
    }),
  ).toBe("an insertion at bare user turn 1: input[0].content[5]");
});
