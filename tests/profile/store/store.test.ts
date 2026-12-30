// The store is the one place a conversion reads a profile from: a write that could leave a half file, a read that
// served another version's profile or a corrupt one, or a missing-profile message that did not name the command
// that builds it would each let a conversion run with the wrong prompt.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type CacheRoot,
  cacheRoot,
  keptDir,
  type Profile,
  profilePath,
} from "../../../src/profile/store/records.ts";
import {
  keptProfiles,
  MissingProfileError,
  readProfile,
  storedProfile,
  storedProfiles,
  writeProfile,
} from "../../../src/profile/store/store.ts";
import { exampleProfile } from "../../helpers/profile/example.ts";

const HARNESS = { name: "example", version: "1.0.0" };
const OTHER = { name: "example", version: "2.0.0" };
const KEY = { harness: HARNESS, model: "probe-model" };
const OTHER_KEY = { harness: OTHER, model: "probe-model" };
const NAMED = { harness: HARNESS, model: "example-model[1m]" };
const CORRUPT: readonly [name: string, text: string, message: RegExp][] = [
  [
    "a file that is not a profile",
    '{"harness":{"name":"example","version":"1.0.0"}}',
    /is not a profile/,
  ],
  [
    "a profile of another version under this version's name",
    JSON.stringify(exampleProfile({ harness: OTHER })),
    /another harness version/,
  ],
  [
    "a profile built under another model string under this one's name",
    JSON.stringify(exampleProfile({ model: "example-model" })),
    /another model/,
  ],
  [
    "a profile whose model string is empty",
    JSON.stringify(exampleProfile({ model: "" })),
    /is not a profile at \/model/,
  ],
  [
    "a profile whose flag disagrees with its open gaps",
    JSON.stringify({ ...exampleProfile(), derived_exact: false }),
    /disagrees with itself/,
  ],
  ["a file that is not JSON", "{not json", /is not JSON/],
  [
    "a profile whose request bodies are not objects",
    JSON.stringify({ ...exampleProfile(), request: { turn: "corrupt", compact: null } }),
    /is not a profile at \/request\/turn/,
  ],
  [
    "a profile missing the request field",
    JSON.stringify({ ...exampleProfile(), request: undefined }),
    /is not a profile/,
  ],
  [
    "a profile whose open list is not a list",
    JSON.stringify({ ...exampleProfile(), gaps: { ...exampleProfile().gaps, open: "corrupt" } }),
    /is not a profile at \/gaps\/open/,
  ],
  [
    "a profile whose prompt is a string",
    JSON.stringify({ ...exampleProfile(), prompt: "corrupt" }),
    /is not a profile at \/prompt/,
  ],
  [
    "a profile whose tools are null",
    JSON.stringify({ ...exampleProfile(), tools: null }),
    /is not a profile at \/tools/,
  ],
  [
    "a profile whose tool is null: the tag tells the branches apart for an object alone",
    JSON.stringify({ ...exampleProfile(), tools: [null] }),
    /is not a profile at \/tools\/0: must be object/,
  ],
  [
    "a profile whose function tool has no name and carries an opaque tool's body: the function branch's fault is named",
    JSON.stringify({ ...exampleProfile(), tools: [{ type: "function", body: {} }] }),
    /is not a profile at \/tools\/0: must have required property 'name'/,
  ],
  [
    "a profile whose compaction body has no session",
    JSON.stringify({
      ...exampleProfile(),
      request: { ...exampleProfile().request, compact: { model: "{model}" } },
    }),
    /is not a profile at \/sessions\/compact/,
  ],
  [
    "a profile whose compaction session has no body",
    JSON.stringify({
      ...exampleProfile(),
      sessions: { ...exampleProfile().sessions, compact: "session-example-compaction" },
    }),
    /is not a profile at \/sessions\/compact/,
  ],
  [
    "a profile whose unstable row is the note-only row of old",
    JSON.stringify({
      ...exampleProfile(),
      gaps: { ...exampleProfile().gaps, unstable: [{ kind: "uuid", note: "record ids" }] },
    }),
    /is not a profile at \/gaps\/unstable\/0/,
  ],
  [
    "a profile whose unstable span runs past the prompt",
    JSON.stringify({
      ...exampleProfile(),
      prompt: { ...exampleProfile().prompt, unstable: [{ start: 0, end: 999 }] },
    }),
    /unstable spans outside the prompt or out of order/,
  ],
  [
    "a profile whose unstable spans overlap",
    JSON.stringify({
      ...exampleProfile(),
      prompt: {
        ...exampleProfile().prompt,
        unstable: [
          { start: 2, end: 6 },
          { start: 4, end: 8 },
        ],
      },
    }),
    /unstable spans outside the prompt or out of order/,
  ],
  [
    "a profile that lists a slot twice",
    JSON.stringify({
      ...exampleProfile(),
      prompt: { ...exampleProfile().prompt, slots: ["cwd", "cwd"] },
    }),
    /is not a profile at \/prompt\/slots/,
  ],
  [
    "a profile with a key the schema does not know",
    JSON.stringify({ ...exampleProfile(), extra: 1 }),
    /is not a profile: must NOT have additional properties/,
  ],
  [
    "a profile without a settled list",
    JSON.stringify({ ...exampleProfile(), gaps: { ...exampleProfile().gaps, settled: undefined } }),
    /is not a profile at \/gaps: must have required property 'settled'/,
  ],
  [
    "a profile whose gap entries lack a note",
    JSON.stringify({
      ...exampleProfile(),
      gaps: { ...exampleProfile().gaps, slots: [{ kind: "cwd" }] },
    }),
    /is not a profile at \/gaps\/slots\/0/,
  ],
];

let scratch: string;
let root: CacheRoot;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "verbatim-store-"));
  root = cacheRoot({ XDG_CACHE_HOME: scratch });
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

test("a written profile reads back equal, and nothing but the one file is left beside it", async () => {
  const profile = exampleProfile();

  const path = await writeProfile(root, profile);

  expect(path).toBe(profilePath(root, KEY));
  expect(await readProfile(root, KEY)).toEqual(profile);
  expect(await readdir(dirname(path))).toEqual(["probe-model.json"]);
  expect(await readFile(path, "utf8")).toEndWith("}\n");
});

test("a missing profile refuses with the prefetch command for that exact version and model", async () => {
  expect(await storedProfile(root, KEY)).toBeUndefined();
  const refusal = await readProfile(root, KEY).catch((error: unknown) => error);

  expect(refusal).toBeInstanceOf(MissingProfileError);
  expect((refusal as Error).message).toBe(
    `no profile for example@1.0.0 under the model probe-model at ${profilePath(root, KEY)}; run \`verbatim prefetch example@1.0.0 --model probe-model\``,
  );
  const named = await readProfile(root, NAMED).catch((error: unknown) => error);
  expect((named as Error).message).toEndWith(
    "run `verbatim prefetch example@1.0.0 --model 'example-model[1m]'`",
  );
});

test("a profile for one version or one model string is not served for another", async () => {
  await writeProfile(root, exampleProfile());

  expect(await storedProfile(root, KEY)).toBeDefined();
  expect(await storedProfile(root, OTHER_KEY)).toBeUndefined();
  expect(await storedProfile(root, NAMED)).toBeUndefined();
});

// A profile built under a harness's own provider identity is its own file beside the launcher's, read under its
// key alone, listed with its provider, and asked for with `--provider` where it is missing.
test("a provider profile is stored, read, listed, and asked for under its key alone", async () => {
  const under = { ...KEY, provider: "openai" };
  await writeProfile(root, exampleProfile({ provider: "openai" }));

  expect(await readProfile(root, under)).toMatchObject({ provider: "openai" });
  expect(await storedProfile(root, KEY)).toBeUndefined();
  expect(await storedProfiles(root, "example")).toEqual([under]);
  const missing = await readProfile(root, { ...NAMED, provider: "openai" }).catch(
    (error: unknown) => error,
  );
  expect((missing as Error).message).toBe(
    `no profile for example@1.0.0 under the model example-model[1m] under the provider openai at ${profilePath(root, { ...NAMED, provider: "openai" })}; run \`verbatim prefetch example@1.0.0 --model 'example-model[1m]' --provider openai\``,
  );
});

test.each(CORRUPT)("%s is refused, naming the rebuild command", async (_name, text, message) => {
  const path = profilePath(root, KEY);
  await writeProfile(root, exampleProfile());
  await writeFile(path, text);

  const refusal = readProfile(root, KEY);

  await expect(refusal).rejects.toThrow(message);
  await expect(refusal).rejects.toThrow(
    "verbatim prefetch example@1.0.0 --model probe-model --rebuild",
  );
  await expect(storedProfile(root, KEY)).rejects.toThrow(message);
});

test("a profile that breaks a rule is refused at write and never reaches the disk", async () => {
  const profile = exampleProfile();
  const broken = { ...profile, prompt: { ...profile.prompt, slots: ["cwd", "cwd"] as const } };

  await expect(writeProfile(root, broken)).rejects.toThrow(
    /^refusing to write .*example@1\.0\.0\/probe-model\.json: it is not a profile at \/prompt\/slots/,
  );
  expect(await storedProfile(root, KEY)).toBeUndefined();
});

// A harness may send no system prompt at all (Codex carries its base instructions as the first developer item),
// and the profile records what the harness sends: an empty prompt text is a profile, beside the refusals above.
test("a profile whose prompt text is empty writes and reads back, since a harness may send no system prompt", async () => {
  const profile = exampleProfile();
  const silent: Profile = { ...profile, prompt: { text: "", slots: [], unstable: [] } };

  await writeProfile(root, silent);
  expect(await readProfile(root, KEY)).toEqual(silent);
});

test("a write whose rename fails leaves no temp file beside what was there", async () => {
  const path = profilePath(root, KEY);
  await mkdir(path, { recursive: true });
  await writeFile(join(path, "occupied"), "");

  const failure = writeProfile(root, exampleProfile());

  await expect(failure).rejects.toThrow();
  expect(await readdir(dirname(path))).toEqual(["probe-model.json"]);
  expect(await readdir(path)).toEqual(["occupied"]);
});

test("the listings read the reference grammar, the model file name, and the entry's kind, and skip the rest", async () => {
  await writeProfile(root, exampleProfile());
  await writeProfile(root, exampleProfile({ model: "example-model[1m]" }));
  await writeProfile(root, exampleProfile({ harness: { name: "example", version: "0.9.0" } }));
  await writeProfile(root, exampleProfile({ harness: { name: "other", version: "1.0.0" } }));
  const versions = dirname(dirname(profilePath(root, KEY)));
  await writeFile(join(versions, ".DS_Store"), "");
  await writeFile(join(versions, "example@1.0.0.json"), "");
  await mkdir(join(versions, "Example@2"));
  await mkdir(join(versions, "example@3.0.0"));
  await writeFile(join(dirname(profilePath(root, KEY)), "leftover.tmp"), "");
  await mkdir(join(dirname(profilePath(root, KEY)), "stray.json"));
  await mkdir(keptDir(root, OTHER_KEY), { recursive: true });
  await mkdir(join(dirname(dirname(keptDir(root, OTHER_KEY))), "stray dir"), { recursive: true });
  await writeFile(join(dirname(keptDir(root, OTHER_KEY)), "example@4.0.0"), "");

  expect(await storedProfiles(root, "example")).toEqual([
    { harness: { name: "example", version: "0.9.0" }, model: "probe-model" },
    { harness: HARNESS, model: "example-model[1m]" },
    KEY,
  ]);
  expect(await storedProfiles(root, "other")).toEqual([
    { harness: { name: "other", version: "1.0.0" }, model: "probe-model" },
  ]);
  expect(await keptProfiles(root, "example")).toEqual([OTHER_KEY]);
  expect(
    await storedProfiles(cacheRoot({ XDG_CACHE_HOME: join(scratch, "missing") }), "example"),
  ).toEqual([]);
});
