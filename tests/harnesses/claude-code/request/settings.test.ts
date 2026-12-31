// The claude-code reader is where a user's files reach the generic settings reader: the three files found at the
// paths the harness reads, in merge order, the workspace ones named as the harness names them; the env block the
// shell rule reads; what the harness would start outside the process, which no profile reading can stand for; and
// the config file's servers and device id. A file read at the wrong path, a plug-in left switched on by a later
// file, a hook event missed, or a profile without a surface read as quiet would each derive a request the
// harness would not send, with no refusal naming it.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { identity } from "es-toolkit";
import { SETTINGS_FILES } from "../../../../src/harnesses/claude-code/harness/records.ts";
import {
  requestSettings,
  settingsEnvironmentOf,
} from "../../../../src/harnesses/claude-code/request/settings.ts";
import { appliedUnder, scopedFilesOf } from "../../../../src/profile/settings/read/reader.ts";
import {
  pointerOf,
  type SettingsProfile,
  type WireOp,
} from "../../../../src/profile/settings/read/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { settingsPlacement } from "../harness/fixtures.ts";

setDefaultTimeout(STORE_CAP);

// The request the effects are applied to: the surface's one op writes a fixed leaf, so any request resolves it.
const CONTROL: JsonObject = { query: "", headers: {}, body: {} };

const SET_GREETING: WireOp = {
  kind: "set",
  at: pointerOf("/body/greeting"),
  value: { kind: "input", at: pointerOf("") },
};

// A hand-authored surface of two keys: one measured effect, one quiet.
const SURFACE: SettingsProfile = {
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
    "/greeting": {
      kind: "measured",
      unit: "value",
      schema: { type: "string" },
      scopes: ["user", "project", "local"],
      reading: {
        kind: "parametric",
        ops: [SET_GREETING],
        verified: ["a", "b"],
        except: [],
      },
    },
    "/theme": {
      kind: "measured",
      unit: "value",
      schema: { type: "string", enum: ["dark", "light"] },
      scopes: ["user", "project", "local"],
      reading: { kind: "quiet", probed: ["dark", "light"] },
    },
  },
};

test("the three files are read in merge order from the config directory and the workspace's .claude, a missing one skipped, and the env block merges with the later file winning", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-settings-"));
  const lab = settingsPlacement(scratch.path);
  lab.set(lab.files.user, { theme: "dark", env: { A: "1", B: "user" } });
  lab.set(lab.files.local, { env: { B: "local", C: "3" } });

  expect(scopedFilesOf(SETTINGS_FILES, lab.placement)).toEqual([
    {
      scope: "user",
      file: lab.files.user,
      settings: { theme: "dark", env: { A: "1", B: "user" } },
    },
    { scope: "local", file: lab.files.local, settings: { env: { B: "local", C: "3" } } },
  ]);
  expect(settingsEnvironmentOf(lab.placement)).toEqual({ A: "1", B: "local", C: "3" });
});

test("what the harness would start outside the process comes back as external runs in file order: a handler under a context-adding event, a plug-in a later file leaves on, and the config file's servers at the two scopes the rows cannot stand for", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-settings-"));
  const lab = settingsPlacement(scratch.path);
  lab.set(lab.files.user, {
    hooks: {
      SessionStart: [{ hooks: [{ type: "command", command: "echo hi" }] }],
      PostToolUse: [{ hooks: [{ type: "command", command: "prettier" }] }],
      Stop: [{ hooks: [] }],
    },
    enabledPlugins: { "alpha@market": true, "beta@market": true },
  });
  lab.set(lab.files.project, { enabledPlugins: { "beta@market": false } });
  lab.set(lab.files.config, {
    mcpServers: { "my-server": { command: "srv" } },
    projects: { [lab.placement.workspace]: { enabledMcpServers: ["x"] } },
  });
  lab.set(join(lab.placement.workspace, ".mcp.json"), { mcpServers: { proj: { command: "p" } } });

  const settings = requestSettings(lab.placement, SURFACE, identity);

  expect(settings.externalRuns.map((run) => [run.kind, run.file, run.key])).toEqual([
    ["hook", lab.files.user, "hooks.SessionStart"],
    ["plug-in", lab.files.user, 'enabledPlugins["alpha@market"]'],
    [
      "server",
      lab.files.config,
      `projects[${JSON.stringify(lab.placement.workspace)}].enabledMcpServers`,
    ],
    ["server", join(lab.placement.workspace, ".mcp.json"), "mcpServers"],
  ]);
  expect(settings.mcpServers).toEqual({
    file: lab.files.config,
    names: new Map([["my-server", "my-server"]]),
  });
  expect(settings.deviceId).toBe("");
});

test("the applied effects come from the surface at the turn's situation, and a profile with no surface takes an empty file and refuses one that sets anything", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-settings-"));
  const lab = settingsPlacement(scratch.path);
  lab.set(lab.files.user, { greeting: "hello", theme: "light" });
  lab.set(lab.files.config, { userID: "device-1" });

  const settings = requestSettings(lab.placement, SURFACE, identity);
  expect(settings.deviceId).toBe("device-1");
  expect(appliedUnder(settings.files, settings.surface, "opening", CONTROL)).toEqual([
    { at: pointerOf("/greeting"), file: lab.files.user, ops: [SET_GREETING], input: "hello" },
  ]);
  expect(() => appliedUnder(settings.files, settings.surface, "continuing", CONTROL)).toThrow(
    /sets \/greeting, whose effect was measured at an opening and this turn is a continuing one/,
  );

  const bare = requestSettings(lab.placement, null, identity);
  expect(() => appliedUnder(bare.files, bare.surface, "opening", CONTROL)).toThrow(
    `${lab.files.user} sets settings, and the profile carries no measured settings surface to read them against (GAPS settings-files); rebuild the profile, or run with --live`,
  );
  lab.set(lab.files.user, {});
  expect(
    appliedUnder(scopedFilesOf(SETTINGS_FILES, lab.placement), null, "opening", CONTROL),
  ).toEqual([]);
});

test("the config file's servers map by the form their tools' names carry, and a non-object or two names of one form refuse by file", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-settings-"));
  const lab = settingsPlacement(scratch.path);
  lab.set(lab.files.config, { mcpServers: { "a.b": {}, c: {} } });
  expect(requestSettings(lab.placement, SURFACE, identity).mcpServers.names).toEqual(
    new Map([
      ["a_b", "a.b"],
      ["c", "c"],
    ]),
  );

  lab.set(lab.files.config, { mcpServers: { "a.b": {}, a_b: {} } });
  expect(() => requestSettings(lab.placement, SURFACE, identity)).toThrow(
    /names the MCP servers a\.b and a_b, whose tools would share the name form a_b/,
  );

  lab.set(lab.files.config, { mcpServers: [] });
  expect(() => requestSettings(lab.placement, SURFACE, identity)).toThrow(
    /sets mcpServers to no object, a shape outside the MCP page's servers by name/,
  );
});
