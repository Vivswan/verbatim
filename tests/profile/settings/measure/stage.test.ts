// The stage is what decides which keys get a run and what each run means: a batch read quiet while the binary had
// dropped the whole file, a key absent from the binary read as quiet, a bisection that lost a key, or a key's cases
// read under another key's value would each put a wrong entry in every profile built. The stage runs here against
// a fake harness whose rules the test owns, so the entries it writes are checked whole and the run count is pinned.
import { expect, setDefaultTimeout, test } from "bun:test";
import pointer from "json-pointer";
import type { Candidate } from "../../../../src/profile/settings/measure/schema.ts";
import {
  measureSettings,
  type SettingsProbe,
} from "../../../../src/profile/settings/measure/stage.ts";
import { pointerOf, type SettingEntry } from "../../../../src/profile/settings/read/records.ts";
import type { JsonObject, JsonValue } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const UNSTABLE: readonly string[] = ["body.metadata.stamp"];
const REPORT_HEAD = "These settings did not load:";

function control(): JsonObject {
  return {
    body: {
      output_config: { effort: "high" },
      metadata: { stamp: "2026-01-01T00:00:00Z" },
      tools: [{ name: "Bash" }, { name: "Read" }, { name: "Edit" }],
    },
    headers: {},
    query: "",
  };
}

// What the fake binary says when it exits on `/exits`, whatever else the file holds.
const EXIT_WORDS = 'exits must be a positive integer; got "x"';

// A fake harness: `/effort` sets the effort leaf (in the files `effortIn` names, every file by default); a `/deny`
// element takes the named tool out; `/bad` at any value makes the binary drop the file, reported on stderr naming
// the scope's own file, so nothing else in that file applies; `/exits` at any value makes it exit before any
// request; `/retries` adds a metadata leaf at 5 alone; `/env/-` and every other key are quiet. The stamp moves
// every run, as a clock would.
function fakeHarness(
  runs: JsonObject[],
  file = "/home/user/settings.json",
  effortIn: readonly string[] = [file],
): SettingsProbe {
  return async (settings) => {
    runs.push(settings);
    if (pointer.has(settings, "/exits")) return { kind: "exited", report: EXIT_WORDS };

    const request = control();
    pointer.set(
      request,
      "/body/metadata/stamp",
      `2026-01-01T00:00:${String(runs.length).padStart(2, "0")}Z`,
    );
    if (pointer.has(settings, "/bad")) {
      return {
        kind: "request",
        request,
        stderr: `${REPORT_HEAD}\n  ${file} (bad): Expected nothing\n`,
      };
    }
    if (pointer.has(settings, "/effort") && effortIn.includes(file)) {
      pointer.set(request, "/body/output_config/effort", pointer.get(settings, "/effort"));
    }
    if (pointer.has(settings, "/retries") && pointer.get(settings, "/retries") === 5) {
      pointer.set(request, "/body/metadata/retries", 5);
    }
    // A leaf that differs between any two consecutive runs of one laid file: the binary's own variation.
    if (pointer.has(settings, "/flaky")) {
      pointer.set(request, "/body/metadata/flaky", runs.length % 2 === 0);
    }
    if (pointer.has(settings, "/deny")) {
      const denied = new Set(pointer.get(settings, "/deny") as string[]);
      pointer.set(
        request,
        "/body/tools",
        (pointer.get(request, "/body/tools") as { name: string }[]).filter(
          (tool) => !denied.has(tool.name),
        ),
      );
    }

    return { kind: "request", request, stderr: "" };
  };
}

// A file the binary drops for a missing sibling (`pair` needs `type` and `command` together, and the stage lays
// `/pair/type` alone) names the sibling, not the laid key; the file held nothing else, so the rejection is the laid
// key's, never a quiet reading.
test("a rejection naming a sibling the laid key requires is the lone laid key's rejected case, not quiet", async () => {
  const probe =
    (file: string): SettingsProbe =>
    async (settings) => {
      const request = control();
      if (!pointer.has(settings, "/pair/type")) return { kind: "request", request, stderr: "" };

      return {
        kind: "request",
        request,
        stderr: `${REPORT_HEAD}\n  ${file} (pair.command): Required\n`,
      };
    };
  const scopeAt = (file: string) => ({ control: control(), probe: probe(file) });

  const entries = await measureSettings({
    scopes: {
      user: scopeAt("/home/user/settings.json"),
      project: scopeAt("/repo/.claude/settings.json"),
      local: scopeAt("/repo/.claude/settings.local.json"),
    },
    unstable: UNSTABLE,
    candidates: [candidate("/pair/type", { type: "string", enum: ["command"] }, ["command"])],
    carried: new Set(["type"]),
    reports,
    batch: 8,
  });

  expect(entries["/pair/type"]).toEqual({
    kind: "measured",
    unit: "value",
    schema: { type: "string", enum: ["command"] },
    scopes: ["user", "project", "local"],
    reading: {
      kind: "by_value",
      cases: [
        {
          value: "command",
          kind: "rejected",
          report: "/home/user/settings.json (pair.command): Required",
        },
      ],
    },
  });
});

// The plug-in's reading of the fake's stderr: one rejection per line under the heading.
function reports(stderr: string): readonly { kind: "rejected"; report: string }[] {
  if (!stderr.startsWith(REPORT_HEAD)) return [];

  return stderr
    .split("\n")
    .slice(1)
    .filter((line) => line.trim() !== "")
    .map((line) => ({ kind: "rejected" as const, report: line.trim() }));
}

const sampled = (...values: [JsonValue, ...JsonValue[]]) => ({ kind: "sampled", values }) as const;

function candidate(
  path: string,
  schema: JsonObject,
  values: [JsonValue, ...JsonValue[]],
  unit: "value" | "element" = "value",
): Candidate {
  return { pointer: pointerOf(path), schema, unit, sampling: sampled(...values) };
}

// Twenty quiet booleans, so the batches hold more than one group.
const QUIET = Array.from({ length: 20 }, (_, index) =>
  candidate(`/quiet${index}`, { type: "boolean" }, [true, false]),
);

const CANDIDATES: readonly Candidate[] = [
  candidate("/effort", { type: "string", enum: ["low", "high"] }, ["low", "high"]),
  candidate("/deny", { type: "string" }, ["Read", "Edit"], "element"),
  candidate("/bad", { type: "integer", default: 1 }, [1, 2]),
  candidate("/exits", { type: "string" }, ["x", "y"]),
  candidate("/retries", { type: "integer", default: 3 }, [3, 1, 5]),
  candidate("/gone", { type: "boolean" }, [true, false]),
  {
    pointer: pointerOf("/blank"),
    schema: { type: "string", pattern: "^x" },
    unit: "value",
    sampling: { kind: "unsampled", why: "a pattern and no given value" },
  },
  candidate("/env/-", { type: "string" }, ["__verbatim_a1__", "__verbatim_a2__"]),
  ...QUIET,
];

test(
  "the stage reads every candidate whole: absent for a name the binary lacks, unsampled as given, quiet over two " +
    "values for a batch that matched the control, by value for a finite active key, parametric for an element key, " +
    "rejected from the binary's own report, rejected in the binary's words where it exited, and by value for a key " +
    "whose third value alone moves, each held in every scope where it read the same (a rejection naming the scope's " +
    "own file included); the batches keep the run count far under one per value",
  async () => {
    const runs: JsonObject[] = [];
    const carried = new Set(
      CANDIDATES.map((one) => one.pointer.split("/").at(-1) ?? "").filter(
        (name) => name !== "gone",
      ),
    );
    const scopeAt = (file: string) => ({ control: control(), probe: fakeHarness(runs, file) });
    const entries = await measureSettings({
      scopes: {
        user: scopeAt("/home/user/settings.json"),
        project: scopeAt("/repo/.claude/settings.json"),
        local: scopeAt("/repo/.claude/settings.local.json"),
      },
      unstable: UNSTABLE,
      candidates: CANDIDATES,
      carried,
      reports,
      batch: 8,
    });

    const expected: Record<string, SettingEntry> = {
      "/gone": { kind: "absent" },
      "/blank": {
        kind: "unsampled",
        why: "a pattern and no given value",
        schema: { type: "string", pattern: "^x" },
      },
      "/effort": {
        kind: "measured",
        unit: "value",
        schema: { type: "string", enum: ["low", "high"] },
        scopes: ["user", "project", "local"],
        reading: {
          kind: "by_value",
          cases: [
            {
              value: "low",
              kind: "effect",
              ops: [
                {
                  kind: "set",
                  at: pointerOf("/body/output_config/effort"),
                  value: { kind: "input", at: pointerOf("") },
                },
              ],
            },
            { value: "high", kind: "quiet" },
          ],
        },
      },
      "/deny": {
        kind: "measured",
        unit: "element",
        schema: { type: "string" },
        scopes: ["user", "project", "local"],
        reading: {
          kind: "parametric",
          ops: [
            {
              kind: "remove_item",
              site: {
                list: pointerOf("/body/tools"),
                item: { kind: "field", key: "name", equals: { kind: "input", at: pointerOf("") } },
              },
            },
          ],
          verified: ["Read", "Edit"],
          except: [],
        },
      },
      "/bad": {
        kind: "measured",
        unit: "value",
        schema: { type: "integer", default: 1 },
        scopes: ["user", "project", "local"],
        reading: {
          kind: "by_value",
          cases: [
            {
              value: 1,
              kind: "rejected",
              report: "/home/user/settings.json (bad): Expected nothing",
            },
            {
              value: 2,
              kind: "rejected",
              report: "/home/user/settings.json (bad): Expected nothing",
            },
          ],
        },
      },
      "/exits": {
        kind: "measured",
        unit: "value",
        schema: { type: "string" },
        scopes: ["user", "project", "local"],
        reading: {
          kind: "by_value",
          cases: [
            { value: "x", kind: "rejected", report: EXIT_WORDS },
            { value: "y", kind: "rejected", report: EXIT_WORDS },
          ],
        },
      },
      "/retries": {
        kind: "measured",
        unit: "value",
        schema: { type: "integer", default: 3 },
        scopes: ["user", "project", "local"],
        reading: {
          kind: "by_value",
          cases: [
            { value: 3, kind: "quiet" },
            { value: 1, kind: "quiet" },
            {
              value: 5,
              kind: "effect",
              ops: [
                {
                  kind: "set",
                  at: pointerOf("/body/metadata/retries"),
                  value: { kind: "input", at: pointerOf("") },
                },
              ],
            },
          ],
        },
      },
      "/env/-": {
        kind: "measured",
        unit: "value",
        schema: { type: "string" },
        scopes: ["user", "project", "local"],
        reading: { kind: "quiet", probed: ["__verbatim_a1__", "__verbatim_a2__"] },
      },
    };
    for (const one of QUIET) {
      expected[one.pointer] = {
        kind: "measured",
        unit: "value",
        schema: { type: "boolean" },
        scopes: ["user", "project", "local"],
        reading: { kind: "quiet", probed: [true, false] },
      };
    }
    expect(entries).toEqual(expected);

    // 26 live candidates, 53 values, in three scopes would be 318 runs one by one at two runs a value. Per scope:
    // the first batch of 8 holds the four actives and bisects in 9 runs, the other three batches pass in 3, the
    // four actives run at two values each, twice a value, in 16, the second round's three batches pass in 3, and
    // the third round's one batch holds the retries key alone, which fails in 1 and runs at its three values twice
    // each in 6: 38, so 114 over the three scopes.
    expect(runs.length).toBe(114);
  },
);

test("a laid settings object nests each pointer's value, wraps an element in its list, and names the open-map probe under a sentinel key", async () => {
  const runs: JsonObject[] = [];
  const scope = { control: control(), probe: fakeHarness(runs) };
  await measureSettings({
    scopes: { user: scope, project: scope, local: scope },
    unstable: UNSTABLE,
    candidates: [
      candidate("/a/b", { type: "boolean" }, [true]),
      candidate("/deny", { type: "string" }, ["Read"], "element"),
      candidate("/env/-", { type: "string" }, ["v"]),
    ],
    carried: new Set(["b", "deny"]),
    reports,
    batch: 8,
  });

  expect(runs[0]).toEqual({ a: { b: true }, deny: ["Read"], env: { __VERBATIM_UNKNOWN__: "v" } });
});

// The user scope's first effect is no guide to the other scopes: laid as their canary where it does not hold there,
// it would fail every batch and bisect each down to single keys. Each scope finds its own, so a key with an effect
// in the user file alone is held to that scope and the other scopes' batches pass as the user's did.
test("a key whose effect holds in the user file alone keeps the other scopes' batches passing: each scope finds its own canary, and the entry holds the user scope alone", async () => {
  const runs: JsonObject[] = [];
  const user = "/home/user/settings.json";
  const scopeAt = (file: string) => ({
    control: control(),
    probe: fakeHarness(runs, file, [user]),
  });
  const quiet = Array.from({ length: 6 }, (_, index) =>
    candidate(`/quiet${index}`, { type: "boolean" }, [true, false]),
  );
  const entries = await measureSettings({
    scopes: {
      user: scopeAt(user),
      project: scopeAt("/repo/.claude/settings.json"),
      local: scopeAt("/repo/.claude/settings.local.json"),
    },
    unstable: UNSTABLE,
    candidates: [
      candidate("/effort", { type: "string", enum: ["low", "high"] }, ["low", "high"]),
      candidate("/deny", { type: "string" }, ["Read", "Edit"], "element"),
      ...quiet,
    ],
    carried: new Set(["effort", "deny", ...quiet.map((one) => one.pointer.slice(1))]),
    reports,
    batch: 8,
  });

  expect(entries["/effort"]).toMatchObject({ kind: "measured", scopes: ["user"] });
  expect(entries["/deny"]).toMatchObject({
    kind: "measured",
    scopes: ["user", "project", "local"],
    reading: { kind: "parametric" },
  });
  for (const one of quiet) {
    expect(entries[one.pointer]).toMatchObject({ scopes: ["user", "project", "local"] });
  }
  // The user scope: one batch bisected to its two actives in 7 runs, the actives at two values each, twice a value,
  // in 8, and the second round's batch in 1; each other scope the same with the effort key reading quiet alone:
  // 7, 4, and 1.
  expect(runs.length).toBe(16 + 12 + 12);
});

// A batch lays a key above another's (the page supplies `env` and `env.X` alike where the schema names no parent):
// the child's write lands inside a copy, never inside the parent's own sample, which every later batch and scope lays again.
test("laying a child key inside a parent's object sample leaves the sample as it was", async () => {
  const runs: JsonObject[] = [];
  const scope = { control: control(), probe: fakeHarness(runs) };
  const parent = candidate("/a", { type: "object" }, [{}]);
  await measureSettings({
    scopes: { user: scope, project: scope, local: scope },
    unstable: UNSTABLE,
    candidates: [parent, candidate("/a/b", { type: "boolean" }, [true])],
    carried: new Set(["a", "b"]),
    reports,
    batch: 8,
  });

  expect(runs[0]).toEqual({ a: { b: true } });
  expect(parent.sampling).toEqual({ kind: "sampled", values: [{}] });
});

// A value whose two runs disagree is the binary's own variation (a snapshot racing a write of its own), no
// setting's effect: stored unstable at the leaves that differed, never as the effect one run happened to show,
// while a stable key beside it reads its effect from the two runs alike.
test("a value the two runs disagree on reads unstable at the leaves that differed, beside a stable key's effect", async () => {
  const runs: JsonObject[] = [];
  const scope = { control: control(), probe: fakeHarness(runs) };
  const entries = await measureSettings({
    scopes: { user: scope, project: scope, local: scope },
    unstable: UNSTABLE,
    candidates: [
      candidate("/flaky", { type: "boolean" }, [true]),
      candidate("/retries", { type: "integer" }, [5]),
    ],
    carried: new Set(["flaky", "retries"]),
    reports,
    batch: 8,
  });

  expect(entries["/flaky"]).toMatchObject({
    reading: {
      kind: "by_value",
      cases: [{ value: true, kind: "unstable", leaves: ["body.metadata.flaky"] }],
    },
  });
  expect(entries["/retries"]).toMatchObject({
    reading: { kind: "by_value", cases: [{ value: 5, kind: "effect" }] },
  });
});
