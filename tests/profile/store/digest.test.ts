// The digests decide a rebuild on first use: the probe digest moves with what the build read of the plug-in and not
// with its slot declaration's order, the rules digest with the derive's sources token by token and not with a
// comment or a reflow.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HARNESSES } from "../../../src/harnesses/contract/harness/registry.ts";
import {
  rulesClosure,
  rulesDigest,
  rulesEntries,
} from "../../../src/harnesses/contract/harness/rules.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { ISO_TIMESTAMP, spanNamer } from "../../../src/profile/measure/unstable.ts";
import { probeDigest } from "../../../src/profile/store/digest.ts";
import { PROBE_MODEL, type UnstableMessage } from "../../../src/profile/store/records.ts";
import {
  MINTED_LEAF,
  MINTING_NAMER,
  UNDECLARED_NAMER,
} from "../../harnesses/example/launch/minting.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { layUnder } from "../../helpers/host/fs.ts";

setDefaultTimeout(STORE_CAP);

const SRC = resolve(import.meta.dir, "..", "..", "..", "src");

const CLOCK = /\d{2}:\d{2}:\d{2}/g;

// The digest decides a rebuild on first use, so it covers what the build read of the plug-in: its suites, its slot
// declaration, how it spells a slot, and its own reading of one, and the leaves its rules declare under their
// grammar, which every comparison of the profile reads.
//
// The slot declaration's order and a record's key order are the plug-in's spelling, no fact of the probe digest; a
// reordered declaration still moves the rules digest, which reads its tokens.
test("probeDigest moves with a probe suite, the model's dialect, a declared slot, a slot's spelling, a rule of the plug-in's own, its prose, a declared leaf, and a launcher-owned leaf, not with the slot declaration's order or a record's key order", () => {
  const digest = probeDigest(example, PROBE_MODEL);

  // A plug-in that now routes the model to another dialect serves another body from the same suites: a stored
  // Messages profile would pass as current and the derive would meet a tool shape it has no reading for.
  expect(probeDigest({ ...example, dialect: () => "openai-chat" }, PROBE_MODEL)).not.toBe(digest);

  expect(probeDigest({ ...example, slots: [...example.slots].reverse() }, PROBE_MODEL)).toBe(
    digest,
  );
  expect(probeDigest({ ...example, slots: example.slots.slice(1) }, PROBE_MODEL)).not.toBe(digest);
  // A provider spelled compaction-first: the same plug-in, its source reordered.
  expect(
    probeDigest(
      { ...example, providers: [{ compaction: "local", id: "example-provider" }] },
      PROBE_MODEL,
    ),
  ).toBe(digest);
  expect(
    probeDigest({ ...example, probe: (model) => example.probe(model).slice(1) }, PROBE_MODEL),
  ).not.toBe(digest);
  expect(
    probeDigest({ ...example, slotProse: { model: [/Model IDs [^\n]*\./g] } }, PROBE_MODEL),
  ).not.toBe(digest);
  expect(
    probeDigest(
      { ...example, slotSite: (_name, value) => [{ before: "at ", text: value }] },
      PROBE_MODEL,
    ),
  ).not.toBe(digest);
  expect(
    probeDigest(
      {
        ...example,
        slotRules: { model: { note: "the model the plug-in reads", value: () => "own" } },
      },
      PROBE_MODEL,
    ),
  ).not.toBe(digest);
  // The declaring rule's identity, not its kind alone: one path moved between two rules of one kind.
  const clocks = (first: readonly string[], second: readonly string[]) =>
    spanNamer([
      { pattern: CLOCK, kind: "timestamp", leaves: first },
      { ...ISO_TIMESTAMP, leaves: second },
    ]);
  expect(
    probeDigest({ ...example, unstableSpan: clocks([MINTED_LEAF], []) }, PROBE_MODEL),
  ).not.toBe(probeDigest({ ...example, unstableSpan: clocks([], [MINTED_LEAF]) }, PROBE_MODEL));
  // The same grammar under both, the declared leaf alone apart.
  expect(probeDigest({ ...example, ...UNDECLARED_NAMER }, PROBE_MODEL)).not.toBe(
    probeDigest({ ...example, ...MINTING_NAMER }, PROBE_MODEL),
  );
  // A leaf the launcher owns moves the verdict too: the class declared, and the same class under another token.
  const entrypoint = {
    owner: "launcher",
    kind: "entrypoint",
    paths: ["body.metadata.user_id"],
    pattern: /"cc_entrypoint":"[^"]*"/g,
  } as const;
  const launching = probeDigest({ ...example, owned: [...example.owned, entrypoint] }, PROBE_MODEL);
  expect(launching).not.toBe(digest);
  expect(
    probeDigest(
      {
        ...example,
        owned: [...example.owned, { ...entrypoint, pattern: /cc_entrypoint=[^;]*;/g }],
      },
      PROBE_MODEL,
    ),
  ).not.toBe(launching);
  expect(
    probeDigest(
      { ...example, owned: [...example.owned, { ...entrypoint, paths: ["body.system[0].text"] }] },
      PROBE_MODEL,
    ),
  ).not.toBe(launching);
  // The home's own entries are verify's to count, not the verdict's: one more leaves the digest still.
  const settings = { owner: "home", kind: "settings", paths: ["body.metadata.user_id"] } as const;
  expect(probeDigest({ ...example, owned: [...example.owned, settings] }, PROBE_MODEL)).toBe(
    digest,
  );
  // A stamped rule's token alone apart: the token is what a comparison holds a live stamp to.
  const stamped = (token: RegExp) =>
    spanNamer([{ pattern: CLOCK, kind: "timestamp", leaves: [MINTED_LEAF], token }]);
  expect(probeDigest({ ...example, unstableSpan: stamped(/\d+/) }, PROBE_MODEL)).not.toBe(
    probeDigest({ ...example, unstableSpan: stamped(/\d{2}/) }, PROBE_MODEL),
  );
  // A message the grammar declares the harness adds on its own timing moves the verdict too: declared, and the
  // same message under another pattern or another role.
  const listing: UnstableMessage = {
    kind: "skill-listing",
    role: "system",
    pattern: /The following skills/g,
    history: "continuous",
  };
  const announcing = (message: UnstableMessage) =>
    probeDigest({ ...example, unstableSpan: spanNamer([], [message]) }, PROBE_MODEL);
  expect(announcing(listing)).not.toBe(digest);
  expect(announcing({ ...listing, pattern: /The following tools/g })).not.toBe(announcing(listing));
  expect(announcing({ ...listing, role: "user" })).not.toBe(announcing(listing));
  expect(announcing({ ...listing, history: "resumed" })).not.toBe(announcing(listing));
});

// The derive digest covers what a derive imports, read from the plug-in's harness.ts and the build, measure and
// probe modules off each file's parse tree: a module a derive reaches outside the request, session and store folders
// (codex's resumed/ catalog, claude-code's shell slot, the slot filling every derive shares) once changed derive
// output under a standing digest.
//
// Of each file it covers the parse tree, never a comment or the space between tokens, so a landing that edits only
// comments keeps every cached profile. The scratch tree plants one plug-in, and each edit says whether the digest
// moves.
const TOY_DERIVE =
  'import type { Shape } from "./types.ts";\nimport { fill } from "../../../profile/measure/slots.ts";\nimport { render } from "../../../request/anthropic.ts";\nexport const derive: Shape = [fill, render];\n';

// The derive with its two rules swapped, one token moved; every trivia variant below is read against it.
const TOY_SWAPPED = TOY_DERIVE.replace("[fill, render]", "[render, fill]");

// The derive importing a module that arrived unimported.
const TOY_ASIDE = `${TOY_DERIVE}import { aside } from "./aside.ts";\n`;

const TOY_SOURCES: Readonly<Record<string, string>> = {
  "harnesses/toy/harness/harness.ts":
    'import { launch } from "../launch/launch.ts";\nimport { derive } from "../request/derive.ts";\nimport schema from "../store/record.schema.json" with { type: "json" };\nexport const toy = [derive, launch, schema];\n',
  "harnesses/toy/request/derive.ts": TOY_DERIVE,
  "harnesses/toy/request/types.ts": "export type Shape = unknown[];\n",
  "harnesses/toy/request/README.md": "# request\n",
  "harnesses/toy/launch/launch.ts": "export const launch = 1;\n",
  "harnesses/toy/store/record.schema.json": "{}\n",
  "harnesses/toy/session/write.ts": "export const w = 1;\n",
  "profile/build/gaps.ts": "export const gaps = 1;\n",
  "profile/measure/slots.ts": "export const fill = 1;\n",
  "profile/probe/suite/fresh.ts": "export const fresh = 1;\n",
  "profile/settings/measure/classify.ts": "export const classify = 1;\n",
  "request/anthropic.ts": "export const render = 1;\n",
  "cli/app/program.ts": "export const program = 1;\n",
};

const TOY_EDITS: readonly [
  what: string,
  files: Readonly<Record<string, string>>,
  moves: boolean,
][] = [
  ["a token of the derive", { "harnesses/toy/request/derive.ts": TOY_SWAPPED }, true],
  [
    "a comment line above the derive",
    {
      "harnesses/toy/request/derive.ts": `// The derive's rules, the renderer first.\n${TOY_SWAPPED}`,
    },
    false,
  ],
  [
    "a JSDoc block on the derive's export",
    {
      "harnesses/toy/request/derive.ts": TOY_SWAPPED.replace(
        "export const derive",
        "/** The derive's rules. */\nexport const derive",
      ),
    },
    false,
  ],
  [
    "a comment after the derive's rules",
    {
      "harnesses/toy/request/derive.ts": TOY_SWAPPED.replace(
        "[render, fill];",
        "[render, fill]; // the renderer first",
      ),
    },
    false,
  ],
  [
    "a reflow of the space between the derive's tokens",
    {
      "harnesses/toy/request/derive.ts": TOY_SWAPPED.replace(
        "derive: Shape = [render, fill];",
        "derive: Shape =\n  [render,\n    fill];",
      ),
    },
    false,
  ],
  [
    "a byte of the launch harness.ts imports",
    { "harnesses/toy/launch/launch.ts": "export const launch = 2;\n" },
    true,
  ],
  [
    "the launch as a function returning its value",
    { "harnesses/toy/launch/launch.ts": "export function launch() { return 2; }\n" },
    true,
  ],
  [
    "a line break after the return, which the parser reads as the statement's end, the tokens unchanged",
    { "harnesses/toy/launch/launch.ts": "export function launch() {\n  return\n  2;\n}\n" },
    true,
  ],
  [
    "a byte of the store schema harness.ts imports",
    { "harnesses/toy/store/record.schema.json": '{"a":1}\n' },
    true,
  ],
  [
    "the space inside the store schema",
    { "harnesses/toy/store/record.schema.json": '{ "a": 1 }\n' },
    false,
  ],
  ["a byte of the shared renderer", { "request/anthropic.ts": "export const render = 2;\n" }, true],
  ["a byte of the slot filling", { "profile/measure/slots.ts": "export const fill = 2;\n" }, true],
  ["a byte of the build's gap rows", { "profile/build/gaps.ts": "export const gaps = 2;\n" }, true],
  [
    "a byte of a probe suite",
    { "profile/probe/suite/fresh.ts": "export const fresh = 2;\n" },
    true,
  ],
  [
    "a byte of a type-only import",
    { "harnesses/toy/request/types.ts": "export type Shape = readonly unknown[];\n" },
    false,
  ],
  [
    "a byte of a writer nothing imports",
    { "harnesses/toy/session/write.ts": "export const w = 2;\n" },
    false,
  ],
  ["a README", { "harnesses/toy/request/README.md": "# the request\n" }, false],
  ["a byte of the CLI", { "cli/app/program.ts": "export const program = 2;\n" }, false],
  [
    "a module arriving unimported",
    { "harnesses/toy/request/aside.ts": "export const aside = 1;\n" },
    false,
  ],
  ["the derive importing it", { "harnesses/toy/request/derive.ts": TOY_ASIDE }, true],
  [
    "a byte of the module now imported",
    { "harnesses/toy/request/aside.ts": "export const aside = 2;\n" },
    true,
  ],
  [
    "the derive importing a text file",
    {
      "harnesses/toy/request/derive.ts": `${TOY_ASIDE}import prompt from "./prompt.txt" with { type: "text" };\n`,
      "harnesses/toy/request/prompt.txt": "Say hello.\n",
    },
    true,
  ],
  [
    "a space inside the text file, which the parser does not read and is its content",
    { "harnesses/toy/request/prompt.txt": "Say  hello.\n" },
    true,
  ],
];

// The import forms, each written with EDGE for the module it names, and whether bun's transpiler, which runs a
// checkout's modules, keeps the statement (measured on bun 1.5.0): a type-only form is erased whole, where tsc's
// verbatim emit keeps a bare `import {}` or `export {} from` of a list binding types alone. The closure follows what
// is kept.
const IMPORT_FORMS: readonly [form: string, loads: boolean][] = [
  ['import { a } from "EDGE";', true],
  ['import a from "EDGE";', true],
  ['import * as ns from "EDGE";', true],
  ['import "EDGE";', true],
  ['import {} from "EDGE";', true],
  ['import { type A, b } from "EDGE";', true],
  ['import a, { type B } from "EDGE";', true],
  ['import type { A } from "EDGE";', false],
  ['import type A from "EDGE";', false],
  ['import type * as N from "EDGE";', false],
  ['import { type A, type B } from "EDGE";', false],
  ['export { a } from "EDGE";', true],
  ['export { type A, b } from "EDGE";', true],
  ['export * from "EDGE";', true],
  ['export * as ns from "EDGE";', true],
  ['export type { A } from "EDGE";', false],
  ['export { type A } from "EDGE";', false],
  ['export type * from "EDGE";', false],
  ['export type * as ns from "EDGE";', false],
  ['export const p = import("EDGE");', true],
  ['export const p = import.defer("EDGE");', true],
  ['export type T = import("EDGE").A;', false],
  ['// import { a } from "EDGE";', false],
  ['export const x = "EDGE";', false],
];

test("the derive digest moves with a token, a statement-ending line break or a rename inside the closure; it stands under a comment, a JSDoc block, a reflow and every edit outside it; a renamed import or an unknown plug-in refuses", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-rules-"));
  const src = join(scratch.path, "src");
  layUnder(src, TOY_SOURCES);
  const elsewhere = join(scratch.path, "another", "checkout", "src");
  layUnder(elsewhere, TOY_SOURCES);

  expect(await rulesClosure(src, rulesEntries(src, "toy"))).toEqual([
    "harnesses/toy/harness/harness.ts",
    "harnesses/toy/launch/launch.ts",
    "harnesses/toy/request/derive.ts",
    "harnesses/toy/store/record.schema.json",
    "profile/build/gaps.ts",
    "profile/measure/slots.ts",
    "profile/probe/suite/fresh.ts",
    "profile/settings/measure/classify.ts",
    "request/anthropic.ts",
  ]);
  let before = await rulesDigest("toy", src);
  expect(before).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(await rulesDigest("toy", elsewhere)).toBe(before);
  for (const [what, files, moves] of TOY_EDITS) {
    layUnder(src, files);
    const after = await rulesDigest("toy", src);
    expect(after !== before, `${what} ${moves ? "moves" : "does not move"} the digest`).toBe(moves);
    before = after;
  }
  renameSync(join(src, "profile/probe/suite/fresh.ts"), join(src, "profile/probe/suite/first.ts"));
  expect(await rulesDigest("toy", src)).not.toBe(before);
  renameSync(
    join(src, "harnesses/toy/launch/launch.ts"),
    join(src, "harnesses/toy/launch/start.ts"),
  );
  await expect(rulesDigest("toy", src)).rejects.toThrow(
    "harnesses/toy/harness/harness.ts imports ../launch/launch.ts, which is no file",
  );
  expect(() => rulesEntries(src, "other")).toThrow("harnesses/other/harness/harness.ts");
});

test("the derive closure follows the import forms bun's transpiler keeps and passes over the type-only ones it erases", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-rules-"));
  const src = join(scratch.path, "src");
  const edgeOf = (index: number): string => `harnesses/toy/request/forms/edge-${index}.ts`;
  const forms = Object.fromEntries(
    IMPORT_FORMS.flatMap(([form], index) => [
      [
        `harnesses/toy/request/forms/form-${index}.ts`,
        `${form.replaceAll("EDGE", `./edge-${index}.ts`)}\n`,
      ],
      [
        edgeOf(index),
        "export const a = 1;\nexport const b = 2;\nexport type A = number;\nexport type B = string;\n",
      ],
    ]),
  );
  layUnder(src, {
    ...TOY_SOURCES,
    ...forms,
    "harnesses/toy/request/derive.ts": `${IMPORT_FORMS.map((_, index) => `import "./forms/form-${index}.ts";\n`).join("")}export const derive = 1;\n`,
  });

  const closure = await rulesClosure(src, rulesEntries(src, "toy"));
  const followed = IMPORT_FORMS.map(([form], index) => [form, closure.includes(edgeOf(index))]);
  expect(followed).toEqual(IMPORT_FORMS.map(([form, loads]) => [form, loads]));
});

// The named gaps of the folder rule: each a module a derive imports from outside request/, session/ and store/.
test("the derive closure of each shipped plug-in reaches its harness records, the slot filling, the build's gap rows and its dialect's renderer, codex's its resumed modules, claude-code's its shell slot, and none the CLI", async () => {
  const closures = new Map<string, string[]>();
  for (const plugin of HARNESSES) {
    closures.set(plugin.name, await rulesClosure(SRC, rulesEntries(SRC, plugin.name)));
  }

  for (const plugin of HARNESSES) {
    const files = closures.get(plugin.name) ?? [];
    expect(files, plugin.name).toContain(`harnesses/${plugin.name}/harness/records.ts`);
    expect(files, plugin.name).toContain("profile/measure/slots.ts");
    expect(files, plugin.name).toContain("profile/build/gaps.ts");
    expect(files, plugin.name).toContain(`request/${plugin.dialect(PROBE_MODEL)}.ts`);
    expect(
      files.some((file) => file.startsWith("cli/")),
      plugin.name,
    ).toBe(false);
  }
  expect(closures.get("codex")).toEqual(
    expect.arrayContaining([
      "harnesses/codex/resumed/updates.ts",
      "harnesses/codex/resumed/catalog.ts",
      "harnesses/codex/harness/end-state.ts",
      "request/openai-responses.ts",
    ]),
  );
  expect(closures.get("claude-code")).toContain("harnesses/claude-code/launch/shell.ts");
  expect(closures.get("claude-code")).toContain("request/anthropic.ts");
});
