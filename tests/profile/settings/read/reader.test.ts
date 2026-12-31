// The reader is where a user's settings file meets what the profile measured: a key the profile does not cover
// passed as quiet, an unmeasured value applied through a template verified on others, a key read at a turn the
// probes never ran, or two files setting one key read as one would each derive a request the harness would not
// send. Every refusal here names the file and the key and points at --live; every pass is one the profile holds.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  environmentOf,
  leavesWriting,
  readSettings,
  type ScopedFile,
} from "../../../../src/profile/settings/read/reader.ts";
import {
  pointerOf,
  type SettingEntry,
  type SettingsProfile,
  type WireOp,
} from "../../../../src/profile/settings/read/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const SET_EFFORT: WireOp = {
  kind: "set",
  at: pointerOf("/body/output_config/effort"),
  value: { kind: "input", at: pointerOf("") },
};
const REMOVE_NAMED: WireOp = {
  kind: "remove_item",
  site: {
    list: pointerOf("/body/tools"),
    item: { kind: "field", key: "name", equals: { kind: "input", at: pointerOf("") } },
  },
};
const REMOVE_WORKFLOW: WireOp = {
  kind: "remove_item",
  site: {
    list: pointerOf("/body/tools"),
    item: { kind: "field", key: "name", equals: { kind: "literal", value: "Workflow" } },
  },
};
const PATCH_TYPED: WireOp = {
  kind: "patch_item",
  site: {
    list: pointerOf("/body/tools"),
    item: { kind: "field", key: "type", equals: { kind: "literal", value: "custom" } },
  },
  ops: [{ kind: "set", at: pointerOf("/description"), value: { kind: "literal", value: "y" } }],
};
// Two edits of one text, one naming the text's pointer and one naming the message by its role: the same text once
// resolved in the control.
const DROP_BASH: WireOp = {
  kind: "edit_text",
  site: { kind: "fixed", at: pointerOf("/body/messages/0/content/0/text") },
  edits: [{ anchor: ["Tools:"], remove: ["Bash"], insert: [] }],
};
const DROP_WRITE: WireOp = {
  kind: "edit_text",
  site: {
    kind: "item",
    site: {
      list: pointerOf("/body/messages"),
      item: { kind: "field", key: "role", equals: { kind: "literal", value: "user" } },
    },
    leaf: pointerOf("/content/0/text"),
  },
  edits: [{ anchor: ["Read"], remove: ["Write"], insert: [] }],
};
const SET_PRESET: WireOp = {
  kind: "set",
  at: pointerOf("/body/metadata/preset"),
  value: { kind: "input", at: pointerOf("") },
};
const LIST_DIRECTORY: WireOp = {
  kind: "edit_text",
  site: { kind: "fixed", at: pointerOf("/body/system/0/text") },
  edits: [
    {
      anchor: [" - Is a git repository: false"],
      remove: [],
      insert: [
        { kind: "literal", text: " - Additional working directories:" },
        { kind: "input", at: pointerOf(""), prefix: "  - ", suffix: "" },
      ],
    },
  ],
};

function measured(
  unit: "value" | "element",
  schema: JsonObject,
  reading: Extract<SettingEntry, { kind: "measured" }>["reading"],
  scopes: ("user" | "project" | "local")[] = ["user", "project", "local"],
): SettingEntry {
  return { kind: "measured", unit, schema, scopes: scopes as never, reading };
}

// A hand-authored settings surface: an effort word by value, a deny element parametric with one exception, a
// directories element parametric with a text edit, an output object by value, a quiet theme, a quiet free string,
// a box whose children are measured two levels down, a describe key patching a tool, a workflows switch by value,
// an absent key, an unsampled key, and an open env map.
const PROFILE: SettingsProfile = {
  sources: [
    {
      kind: "schema",
      url: "https://example.com/settings.json",
      digest: "sha256:0",
      fetched_at: "2026-01-01T00:00:00Z",
    },
  ],
  coverage: { situations: ["opening"], scopes: ["user", "project", "local"], placement: [] },
  entries: {
    "/effort": measured(
      "value",
      { type: "string", enum: ["low", "high"] },
      {
        kind: "by_value",
        cases: [
          { value: "low", kind: "effect", ops: [SET_EFFORT] },
          { value: "high", kind: "quiet" },
        ],
      },
    ),
    "/permissions/deny": measured(
      "element",
      { type: "array", items: { type: "string" }, uniqueItems: true },
      {
        kind: "parametric",
        ops: [REMOVE_NAMED],
        verified: ["Read", "Edit"],
        except: [
          {
            value: "Bash",
            kind: "unrenderable",
            leaves: ["body.tools", "body.messages[0].content"],
          },
        ],
      },
    ),
    "/permissions/additionalDirectories": measured(
      "element",
      { type: "array", items: { type: "string" } },
      {
        kind: "parametric",
        ops: [LIST_DIRECTORY],
        verified: ["/home/user/other", "/home/user/more"],
        except: [],
      },
    ),
    "/theme": measured(
      "value",
      { type: "string", enum: ["dark", "light"] },
      {
        kind: "quiet",
        probed: ["dark", "light"],
      },
    ),
    "/enableWorkflows": measured(
      "value",
      { type: "boolean" },
      {
        kind: "by_value",
        cases: [
          { value: true, kind: "quiet" },
          { value: false, kind: "effect", ops: [REMOVE_WORKFLOW] },
        ],
      },
      ["user"],
    ),
    "/cleanupPeriodDays": measured(
      "value",
      { type: "integer", minimum: 1 },
      {
        kind: "by_value",
        cases: [
          { value: 30, kind: "quiet" },
          {
            value: 0,
            kind: "rejected",
            report: "settings.json (cleanupPeriodDays): Number must be >= 1",
          },
        ],
      },
    ),
    "/output": measured(
      "value",
      { type: "object" },
      {
        kind: "by_value",
        cases: [
          {
            value: {},
            kind: "effect",
            ops: [
              {
                kind: "set",
                at: pointerOf("/body/output_config"),
                value: { kind: "literal", value: {} },
              },
            ],
          },
        ],
      },
    ),
    "/editor": measured(
      "value",
      { type: "string" },
      { kind: "quiet", probed: ["__verbatim_a1__", "__verbatim_a2__"] },
    ),
    "/box": {
      kind: "unsampled",
      why: "its children are probed",
      schema: { type: "object", required: ["on"], properties: { on: { type: "boolean" } } },
    },
    "/box/on": measured(
      "value",
      { type: "boolean" },
      {
        kind: "by_value",
        cases: [
          {
            value: true,
            kind: "effect",
            ops: [
              {
                kind: "set",
                at: pointerOf("/body/flags/on"),
                value: { kind: "literal", value: true },
              },
            ],
          },
          { value: false, kind: "quiet" },
        ],
      },
    ),
    "/closed": {
      kind: "unsampled",
      why: "its children are probed",
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { on: { type: "boolean" } },
      },
    },
    "/closed/on": measured("value", { type: "boolean" }, { kind: "quiet", probed: [true, false] }),
    "/box/net/deep": measured(
      "value",
      { type: "boolean" },
      {
        kind: "by_value",
        cases: [
          {
            value: true,
            kind: "effect",
            ops: [
              {
                kind: "set",
                at: pointerOf("/body/flags/deep"),
                value: { kind: "literal", value: true },
              },
            ],
          },
          { value: false, kind: "quiet" },
        ],
      },
    ),
    "/describe": measured(
      "value",
      { type: "string" },
      {
        kind: "by_value",
        cases: [
          {
            value: "Read",
            kind: "effect",
            ops: [
              {
                kind: "patch_item",
                site: {
                  list: pointerOf("/body/tools"),
                  item: { kind: "field", key: "name", equals: { kind: "literal", value: "Read" } },
                },
                ops: [
                  {
                    kind: "set",
                    at: pointerOf("/description"),
                    value: { kind: "literal", value: "x" },
                  },
                ],
              },
            ],
          },
        ],
      },
    ),
    "/pin": measured(
      "value",
      { type: "string" },
      { kind: "by_value", cases: [{ value: "custom", kind: "effect", ops: [PATCH_TYPED] }] },
    ),
    "/preset": measured(
      "value",
      { type: "string" },
      {
        kind: "parametric",
        ops: [SET_PRESET],
        verified: ["a", "b"],
        except: [
          {
            value: "fast",
            kind: "effect",
            ops: [
              {
                kind: "set",
                at: pointerOf("/body/output_config/effort"),
                value: { kind: "literal", value: "low" },
              },
            ],
          },
        ],
      },
    ),
    "/deny_lines": measured(
      "element",
      { type: "array", items: { type: "string" } },
      {
        kind: "by_value",
        cases: [
          { value: "Bash", kind: "effect", ops: [DROP_BASH] },
          { value: "Write", kind: "effect", ops: [DROP_WRITE] },
        ],
      },
    ),
    "/racy": measured(
      "value",
      { type: "boolean" },
      {
        kind: "by_value",
        cases: [
          { value: true, kind: "unstable", leaves: ["body.messages[0].content[0].text"] },
          { value: false, kind: "quiet" },
        ],
      },
    ),
    "/gone": { kind: "absent" },
    "/blank": {
      kind: "unsampled",
      why: "a pattern and no given value",
      schema: { type: "string", pattern: "^x" },
    },
    "/env/-": measured("value", { type: "string" }, { kind: "quiet", probed: ["a", "b"] }),
    "/env/EFFORT": measured(
      "value",
      { type: "string", enum: ["low"] },
      {
        kind: "by_value",
        cases: [{ value: "low", kind: "effect", ops: [SET_EFFORT] }],
      },
    ),
  },
};

// The request the ops are applied to, as the probe sent it: the items the anchors resolve to, and the text the
// directory edit anchors on.
const CONTROL: JsonObject = {
  query: "",
  headers: {},
  body: {
    output_config: { effort: "high" },
    tools: [
      { name: "Read", type: "custom" },
      { name: "Edit", type: "custom_edit" },
      { name: "Workflow" },
    ],
    system: [{ type: "text", text: "Env:\n - Is a git repository: false" }],
    messages: [
      { role: "user", content: [{ type: "text", text: "Tools:\nBash\nRead\nWrite\nEnd" }] },
    ],
  },
};

const FILE = "/home/user/.claude/settings.json";

function user(settings: JsonObject): ScopedFile {
  return { scope: "user", file: FILE, settings };
}

function project(settings: JsonObject): ScopedFile {
  return { scope: "project", file: "/repo/.claude/settings.json", settings };
}

test("a measured key applies its case or its template with the user's value, each element of a list on its own against the items schema, and a quiet key passes at its probed values; the env block comes back merged as strings", () => {
  const read = readSettings(
    [
      user({
        effort: "low",
        theme: "light",
        permissions: { deny: ["Read", "Edit"] },
        env: { MY_OWN: "1" },
      }),
      project({ env: { OTHER: "x" } }),
    ],
    PROFILE,
    "opening",
    CONTROL,
  );

  expect(read).toEqual([
    { at: pointerOf("/effort"), file: FILE, ops: [SET_EFFORT], input: "low" },
    { at: pointerOf("/permissions/deny"), file: FILE, ops: [REMOVE_NAMED], input: "Read" },
    { at: pointerOf("/permissions/deny"), file: FILE, ops: [REMOVE_NAMED], input: "Edit" },
  ]);
  expect(
    environmentOf(
      [user({ env: { MY_OWN: "1" } }), project({ env: { OTHER: "x", MY_OWN: "2" } })],
      "env",
    ),
  ).toEqual({
    MY_OWN: "2",
    OTHER: "x",
  });
});

const REFUSALS: readonly [name: string, files: ScopedFile[], message: string][] = [
  [
    "a key the surface does not cover",
    [user({ unknownKey: 1 })],
    `${FILE} sets /unknownKey, which the profile's settings surface does not cover (GAPS settings-files); run with --live`,
  ],
  [
    "a key the pinned binary lacks",
    [user({ gone: true })],
    `${FILE} sets /gone, a key the pinned binary's bytes do not carry (GAPS settings-files); run with --live`,
  ],
  [
    "a key no value could be drawn for",
    [user({ blank: "x1" })],
    `${FILE} sets /blank, which the build could not probe: a pattern and no given value (GAPS settings-files); run with --live`,
  ],
  [
    "a value outside the key's schema",
    [user({ effort: "medium" })],
    `${FILE} sets /effort, outside its schema: must be equal to one of the allowed values (GAPS settings-files); run with --live`,
  ],
  [
    "an unmeasured value of a key read by value",
    [user({ cleanupPeriodDays: 45 })],
    `${FILE} sets /cleanupPeriodDays, a value the build did not probe (GAPS settings-files); run with --live`,
  ],
  [
    "a value the binary rejected",
    [user({ cleanupPeriodDays: 0 })],
    `${FILE} sets /cleanupPeriodDays, outside its schema: must be >= 1 (GAPS settings-files); run with --live`,
  ],
  [
    "an element the template does not cover",
    [user({ permissions: { deny: ["Bash"] } })],
    `${FILE} sets /permissions/deny at element 0, which moved the request where no op rebuilds it (body.tools, body.messages[0].content) (GAPS settings-files); run with --live`,
  ],
  [
    "a list outside the key's own schema, held once as a whole",
    [user({ permissions: { deny: ["Read", "Read"] } })],
    `${FILE} sets /permissions/deny, outside its schema: must NOT have duplicate items (items ## 1 and 0 are identical) (GAPS settings-files); run with --live`,
  ],
  [
    "an element list where the schema wants one",
    [user({ permissions: { deny: "Read" } })],
    `${FILE} sets /permissions/deny, a value where the build probed a list of elements (GAPS settings-files); run with --live`,
  ],
  [
    "a key in a scope the probes did not cover",
    [project({ enableWorkflows: false })],
    `/repo/.claude/settings.json sets /enableWorkflows, measured in the user file alone (GAPS settings-files); run with --live`,
  ],
  [
    "one key set in two files",
    [user({ effort: "low" }), project({ effort: "high" })],
    `/repo/.claude/settings.json sets /effort beside ${FILE}, a pair the build did not probe (GAPS settings-files); run with --live`,
  ],
  [
    "a key with an effect at a turn the probes did not reach",
    [user({ effort: "low" })],
    `${FILE} sets /effort, whose effect was measured at an opening and this turn is a continuing one (GAPS settings-files); run with --live`,
  ],
  [
    "two keys whose ops meet at one leaf",
    [user({ effort: "low", env: { EFFORT: "low" } })],
    `${FILE} sets /env/EFFORT and /effort, whose effects meet at /body/output_config/effort, a pair the build did not probe (GAPS settings-files); run with --live`,
  ],
  [
    "two elements of one key whose edits meet in one text",
    [user({ permissions: { additionalDirectories: ["/a", "/b"] } })],
    `${FILE} sets /permissions/additionalDirectories with two elements whose edits meet in one text, a pair the build did not probe (GAPS settings-files); run with --live`,
  ],
  [
    "two keys whose ops meet at a leaf and the object above it",
    [user({ effort: "low", output: {} })],
    `${FILE} sets /output and /effort, whose effects meet at /body/output_config/effort, a pair the build did not probe (GAPS settings-files); run with --live`,
  ],
  [
    "a free value a quiet key was never probed at",
    [user({ editor: "vim" })],
    `${FILE} sets /editor, a value the build did not probe: the key read quiet at ["__verbatim_a1__","__verbatim_a2__"] alone (GAPS settings-files); run with --live`,
  ],
  [
    "an object missing a child its own schema requires, before its children are read",
    [user({ box: { net: { deep: true } } })],
    `${FILE} sets /box, outside its schema: must have required property 'on' (GAPS settings-files); run with --live`,
  ],
  [
    "a child outside the object's schema, named by its leaf and never its value",
    [user({ box: { on: "yes" } })],
    `${FILE} sets /box, outside its schema at /box/on: must be boolean (GAPS settings-files); run with --live`,
  ],
  [
    "a key a closed object does not admit, named by the key",
    [user({ closed: { typo: true } })],
    `${FILE} sets /closed, outside its schema at /closed/typo: must NOT have additional properties (GAPS settings-files); run with --live`,
  ],
  [
    "two keys whose anchors name one item by different fields, told by the item they resolve to",
    [user({ pin: "custom", describe: "Read" })],
    `${FILE} sets /describe and /pin, whose effects meet at /body/tools (an item by its type), a pair the build did not probe (GAPS settings-files); run with --live`,
  ],
  [
    "two elements whose edits name one text by its pointer and by the message's role, in one order",
    [user({ deny_lines: ["Bash", "Write"] })],
    `${FILE} sets /deny_lines with two elements whose edits meet in one text, a pair the build did not probe (GAPS settings-files); run with --live`,
  ],
  [
    "two elements whose edits name one text by its pointer and by the message's role, in the other order",
    [user({ deny_lines: ["Write", "Bash"] })],
    `${FILE} sets /deny_lines with two elements whose edits meet in one text, a pair the build did not probe (GAPS settings-files); run with --live`,
  ],
  [
    "a value whose two runs disagreed",
    [user({ racy: true })],
    `${FILE} sets /racy, whose effect differed between the build's two runs (body.messages[0].content[0].text) (GAPS settings-files); run with --live`,
  ],
  [
    "two keys in two files whose ops meet at one leaf, each file named",
    [user({ effort: "low" }), project({ env: { EFFORT: "low" } })],
    `/repo/.claude/settings.json sets /env/EFFORT and ${FILE} sets /effort, whose effects meet at /body/output_config/effort, a pair the build did not probe (GAPS settings-files); run with --live`,
  ],
];

test.each(REFUSALS)("refuses by name: %s", (name, files, message) => {
  const situation = name.includes("turn the probes did not reach") ? "continuing" : "opening";

  expect(() => readSettings(files, PROFILE, situation, CONTROL)).toThrow(message);
});

test("a quiet key at a continuing turn passes, and a value the binary rejected at a schema-valid value refuses with the binary's own report", () => {
  expect(readSettings([user({ theme: "dark" })], PROFILE, "continuing", CONTROL)).toEqual([]);

  const rejected: SettingsProfile = {
    ...PROFILE,
    entries: {
      "/mode": measured(
        "value",
        { type: "string" },
        {
          kind: "by_value",
          cases: [
            { value: "delegate", kind: "rejected", report: "settings.json (mode): Invalid value" },
          ],
        },
      ),
    },
  };
  expect(() => readSettings([user({ mode: "delegate" })], rejected, "opening", CONTROL)).toThrow(
    `${FILE} sets /mode, which the binary refused: settings.json (mode): Invalid value (GAPS settings-files); run with --live`,
  );
});

// The key naming the file's own schema is what the vendor's docs tell a user to write first; it names no setting
// and the surface has no entry for it, so it passes without a word.
test("the file's $schema key is no setting and applies nothing", () => {
  const files = [user({ $schema: "https://example.com/settings.json", theme: "dark" })];

  expect(readSettings(files, PROFILE, "opening", CONTROL)).toEqual([]);
});

// The turns an effect applies at are the surface's coverage, not a word of the reader's: a profile whose probes
// covered continuing turns too applies the effect there.
test("an effect applies at every situation the surface's coverage names", () => {
  const covering: SettingsProfile = {
    ...PROFILE,
    coverage: { ...PROFILE.coverage, situations: ["opening", "continuing"] },
  };

  expect(readSettings([user({ effort: "low" })], covering, "continuing", CONTROL)).toEqual([
    { at: pointerOf("/effort"), file: FILE, ops: [SET_EFFORT], input: "low" },
  ]);
  expect(() => readSettings([user({ effort: "low" })], covering, "compaction", CONTROL)).toThrow(
    `${FILE} sets /effort, whose effect was measured at an opening and a continuing one and this turn is a compaction (GAPS settings-files); run with --live`,
  );
});

// The reader walks the file's keys down to the leaves the profile measured, however deep: a key two levels down
// applies, and the object above it is held to its own entry's schema on the way.
test("a key measured below another applies from the file's nested object, each level read in turn", () => {
  const files = [user({ box: { on: true, net: { deep: true } } })];

  expect(readSettings(files, PROFILE, "opening", CONTROL).map((one) => one.at)).toEqual([
    pointerOf("/box/on"),
    pointerOf("/box/net/deep"),
  ]);
});

// A quiet reading speaks for what it probed: the placeholder word itself passes, a finite domain's every word passes
// (`/theme`), and a free value refuses (the table above).
test("a quiet free-string key passes at a probed word alone", () => {
  expect(readSettings([user({ editor: "__verbatim_a1__" })], PROFILE, "opening", CONTROL)).toEqual(
    [],
  );
});

// Two keys' writes compare by the item they resolve to: a remove by the user's value and a patch by a literal name
// the same tool, so the pair refuses in either file order.
test.each([
  { permissions: { deny: ["Read"] }, describe: "Read" },
  { describe: "Read", permissions: { deny: ["Read"] } },
])(
  "a remove by input and a patch by literal of one item refuse as a meeting pair, the place spelled without the value: %o",
  (settings) => {
    expect(() => readSettings([user(settings)], PROFILE, "opening", CONTROL)).toThrow(
      /sets \/(describe|permissions\/deny) and \/(permissions\/deny|describe), whose effects meet at \/body\/tools \(an item by its name\), a pair the build did not probe/,
    );
  },
);

// Two anchors that resolve to different items do not meet, whatever their fields; the pair applies.
test("a remove and a patch resolving to different items apply as a pair", () => {
  const files = [user({ describe: "Read", permissions: { deny: ["Edit"] } })];

  expect(readSettings(files, PROFILE, "opening", CONTROL).map((one) => one.at)).toEqual([
    pointerOf("/describe"),
    pointerOf("/permissions/deny"),
  ]);
});

// A derive that sets a leaf itself asks which keys' effects write it at any value: a key quiet at the value set but
// with an effect on the leaf at another is listed, one writing above it too, a quiet key and one writing elsewhere
// are not.
test("leavesWriting lists the leaves whose entry's effects write a place at any of its values, the quiet one set included", () => {
  const files = [
    user({ effort: "high", theme: "dark", output: {}, permissions: { deny: ["Read"] } }),
  ];
  const effort = pointerOf("/body/output_config/effort");

  expect(leavesWriting(files, PROFILE, effort, CONTROL).map((one) => one.at)).toEqual([
    pointerOf("/effort"),
    pointerOf("/output"),
  ]);
  expect(leavesWriting([user({ theme: "dark" })], PROFILE, effort, CONTROL)).toEqual([]);
  // A template writing elsewhere with an exception that writes the leaf: listed at the exception's value and at a
  // value the template covers alike, since the exception is one of the key's cases.
  for (const preset of ["fast", "a", "other"]) {
    expect(
      leavesWriting([user({ preset })], PROFILE, effort, CONTROL).map((one) => one.at),
    ).toEqual([pointerOf("/preset")]);
  }
});

// The fill runs on the ops a file applies, never on the member whole: an entry no file sets may carry a marker the
// placement has no value for (a workspace path with no workspace, a git user outside a repository), and a request
// with no settings file derives all the same; a file applying that op refuses by the slot's name.
test("the fill runs on the ops a file applies, not on the member", () => {
  const filled: WireOp[][] = [];
  const fill = <T extends readonly WireOp[]>(ops: T): T => {
    filled.push([...ops]);

    return ops;
  };
  const refusing = <T extends readonly WireOp[]>(_ops: T): T => {
    throw new Error("no value for the cwd slot");
  };

  expect(readSettings([], PROFILE, "opening", CONTROL, refusing)).toEqual([]);
  expect(readSettings([user({ effort: "high" })], PROFILE, "opening", CONTROL, refusing)).toEqual(
    [],
  );
  expect(
    readSettings([user({ effort: "low" })], PROFILE, "opening", CONTROL, fill).map(
      (one) => one.ops,
    ),
  ).toEqual([[SET_EFFORT]]);
  expect(filled).toEqual([[SET_EFFORT]]);
  expect(() =>
    readSettings([user({ effort: "low" })], PROFILE, "opening", CONTROL, refusing),
  ).toThrow("no value for the cwd slot");
});
