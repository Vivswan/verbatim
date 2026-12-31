// A profile with an open gap served as derived-exact would hand out a request that differs from the harness's own,
// which is the one thing the tool promises not to do. The two profile types make that pair unrepresentable and
// `profileOf` is the one place the shape is chosen. The two refused pairings are exported constants typed as the
// whole union, so a widened discriminant is caught too: the typecheck is their test. The cache layout is user-facing
// (the README names it, and `profile build --keep` leaves files in it), so the paths are pinned where they leave the
// program, under a root only `cacheRoot` can make.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  cacheRoot,
  type ExactProfile,
  type Gaps,
  type InexactProfile,
  keptDir,
  keyFileName,
  keyOfFileName,
  modelFileName,
  modelOfFileName,
  type OpenGap,
  type Profile,
  type ProfileFields,
  printUnstableRow,
  profileOf,
  profilePath,
} from "../../../src/profile/store/records.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const HARNESS = { name: "example", version: "0.1.0" };
const KEY = { harness: HARNESS, model: "example-model" };
const FIELDS: ProfileFields = {
  harness: HARNESS,
  model: "example-model",
  binary: "/opt/example/bin/example",
  os: "linux",
  built_at: "2026-01-01T00:00:00Z",
  probe_digest: "sha256:0",
  rules_digest: "sha256:0",
  fence: "none",
  prompt: { text: "You work in {cwd}.", slots: ["cwd"], unstable: [] },
  tools: [],
  wrapping: {
    first_turn: { blocks_before: [], text: { prefix: "", suffix: "" }, blocks_after: [] },
    tool_result: { prefix: "", suffix: "" },
    compaction_prompt: "Summarize the conversation.",
  },
  request: {
    turn: { query: "", headers: {}, body: { model: "example-model", messages: [] } },
    compact: null,
    members: {},
    process: null,
  },
  exemplars: {},
  side_calls: [],
  model_labels: [],
  unstable_leaves: [],
  owned_leaves: [],
  settings: null,
  sessions: { turn: "session-fixture", compact: null, members: {}, process: null },
};
const CLOSED: Gaps<readonly []> = {
  slots: [],
  unstable: [],
  open: [],
  unverified: [],
  settled: [],
};
const OPEN: Gaps<readonly [OpenGap]> = {
  ...CLOSED,
  open: [
    {
      kind: "first-turn block",
      note: "a block the derived path does not reproduce",
      history: "resumed",
    },
  ],
};
const EXACT: ExactProfile = { ...FIELDS, derived_exact: true, gaps: CLOSED };
const INEXACT: InexactProfile = { ...FIELDS, derived_exact: false, gaps: OPEN };
// @ts-expect-error an open row beside derived_exact: true has no profile type
export const OPEN_EXACT: Profile = { ...FIELDS, derived_exact: true, gaps: OPEN };
// @ts-expect-error an empty open list beside derived_exact: false has no profile type
export const CLOSED_INEXACT: Profile = { ...FIELDS, derived_exact: false, gaps: CLOSED };
// @ts-expect-error a bare string is not a CacheRoot, so no caller can hand the path functions a relative root
export const bareRootProfilePath = (): string => profilePath("/cache/verbatim", KEY);
// @ts-expect-error the same for the kept dir
export const bareRootKeptDir = (): string => keptDir("/cache/verbatim", KEY);
const LOCAL = "C:\\Users\\user\\AppData\\Local";
// Hand-authored environments per platform, each variable absent, empty, relative or absolute: XDG_CACHE_HOME wins
// everywhere when absolute, macOS keeps the POSIX default, and Windows reads LOCALAPPDATA, never HOME.
const CACHE_ROOTS = [
  ["linux", { HOME: "/home/user", XDG_CACHE_HOME: "/cache" }, "/cache/verbatim"],
  ["linux", { HOME: "/home/user" }, "/home/user/.cache/verbatim"],
  ["linux", { HOME: "/home/user", XDG_CACHE_HOME: "" }, "/home/user/.cache/verbatim"],
  ["linux", { HOME: "/home/user", XDG_CACHE_HOME: "cache" }, "/home/user/.cache/verbatim"],
  ["darwin", { HOME: "/Users/user", XDG_CACHE_HOME: "/cache" }, "/cache/verbatim"],
  ["darwin", { HOME: "/Users/user" }, "/Users/user/.cache/verbatim"],
  ["win32", { LOCALAPPDATA: LOCAL, XDG_CACHE_HOME: "D:\\cache" }, "D:\\cache\\verbatim"],
  ["win32", { LOCALAPPDATA: LOCAL }, `${LOCAL}\\verbatim`],
  ["win32", { LOCALAPPDATA: LOCAL, XDG_CACHE_HOME: "" }, `${LOCAL}\\verbatim`],
  ["win32", { LOCALAPPDATA: LOCAL, XDG_CACHE_HOME: "cache" }, `${LOCAL}\\verbatim`],
  ["win32", { HOME: "C:\\Users\\user", LOCALAPPDATA: LOCAL }, `${LOCAL}\\verbatim`],
] as const;
const NO_CACHE_ROOT = [
  ["linux", {}, "HOME"],
  ["linux", { HOME: "" }, "HOME"],
  ["linux", { HOME: "home" }, "HOME"],
  ["linux", { HOME: "home", XDG_CACHE_HOME: "cache" }, "HOME"],
  ["win32", {}, "LOCALAPPDATA"],
  ["win32", { LOCALAPPDATA: "" }, "LOCALAPPDATA"],
  ["win32", { LOCALAPPDATA: "AppData\\Local", XDG_CACHE_HOME: "cache" }, "LOCALAPPDATA"],
  ["win32", { HOME: "C:\\Users\\user" }, "LOCALAPPDATA"],
] as const;

test("profileOf takes the shape from the open list, so derived_exact never sits beside an open row", () => {
  expect(profileOf(FIELDS, CLOSED)).toEqual(EXACT);
  expect(profileOf(FIELDS, OPEN)).toEqual(INEXACT);
});

test("the profile file and the kept dir sit in the documented layout, one per version and model, under a root only cacheRoot makes", () => {
  const root = cacheRoot({ XDG_CACHE_HOME: "/cache" });

  expect(profilePath(root, KEY)).toBe("/cache/verbatim/profiles/example@0.1.0/example-model.json");
  expect(keptDir(root, KEY)).toBe("/cache/verbatim/kept/example@0.1.0/example-model");
});

// A profile built under a harness's own provider identity sits beside the launcher's own, the provider after the
// model behind an `@`, which no encoded model or provider spells, so the two never share a file and a listing reads
// the key back whole; a name with an empty provider half is no key's.
test("a provider key's file name reads back whole, a plain one as the launcher's own, and an empty provider half is refused", () => {
  const odd = { ...KEY, model: "vendor/model", provider: "My Provider" };

  expect(keyOfFileName(KEY.harness, keyFileName(odd))).toEqual(odd);
  expect(keyOfFileName(KEY.harness, "example-model")).toEqual(KEY);
  expect(() => keyOfFileName(KEY.harness, "example-model@")).toThrow("is not a profile file name");
});

// A model string reaches the disk as its own name: a provider prefix carries `/` and `.`, a Bedrock id `:`, a
// context tag `[1m]`, and a capital would merge with its lowercase on a case-insensitive disk.
test.each([
  ["probe-model", "probe-model"],
  ["claude-sonnet-4-5", "claude-sonnet-4-5"],
  [
    "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
    "us%2Eanthropic%2Eclaude-sonnet-4-5-20250929-v1%3A0",
  ],
  ["claude-sonnet-4-5[1m]", "claude-sonnet-4-5%5B1m%5D"],
  ["Claude-Sonnet", "%43laude-%53onnet"],
  ["vendor/model", "vendor%2Fmodel"],
  ["50%", "50%25"],
  ["..", "%2E%2E"],
  ["na\u00efve", "na%C3%AFve"],
])("the model %j is the file name %s, and reads back from it", (model, name) => {
  expect(modelFileName(model)).toBe(name);
  expect(modelOfFileName(name)).toBe(model);
});

test.each(["A", "%61", "%zz", "a.b"])(
  "%s is no model file name, since the encoder never writes it, so the inverse refuses it",
  (name) => {
    expect(() => modelOfFileName(name)).toThrow(`${name} is not a model file name`);
  },
);

test.each(CACHE_ROOTS)(
  "on %s, cacheRoot(%j) is %s: XDG_CACHE_HOME first, then the platform's own variable, each counting only when absolute",
  (platform, env, root) => {
    expect<string>(cacheRoot(env, platform)).toBe(root);
  },
);

test.each(NO_CACHE_ROOT)(
  "on %s, cacheRoot(%j) refuses naming %s rather than placing the cache under the cwd",
  (platform, env, variable) => {
    expect(() => cacheRoot(env, platform)).toThrow(
      `no cache root: neither XDG_CACHE_HOME nor ${variable} is an absolute path`,
    );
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
      where: "bare user turn 1: body.input[0].content",
      span: { start: 5, end: 5 },
      excerpt: "",
    }),
  ).toBe("an insertion at bare user turn 1: body.input[0].content[5]");
});
