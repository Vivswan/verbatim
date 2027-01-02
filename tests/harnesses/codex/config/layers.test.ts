// The trusted project layers through the derive: a trusted layer's keys settle the request over the home's as the
// loader merges the layer over it, the same layer untrusted changes nothing, and a refusal names the file that set
// the key, each as a fenced run of 0.180.0 measured Codex sends it (GAPS project-layer). The rollouts and profiles
// are the hand-authored fixtures under tests/fixtures/sessions/codex.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { attempt } from "es-toolkit";
import { deriveRequest } from "../../../../src/harnesses/codex/request/derive.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { ExternalRunError } from "../../../../src/harnesses/contract/harness/harness.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { PROFILE, readFixtureDocument } from "../harness/fixtures.ts";
import {
  bodyOf,
  claiming,
  FIXTURES,
  firstText,
  fresh,
  GO_ON,
  injectedTexts,
  inputOf,
  metadataOf,
  NAMED,
  PROFILE_LITE,
  RECORDED,
  requestFor,
  settingsOf,
  stepless,
  texts,
  trusting,
  withPlacement,
} from "../request/helpers.ts";

setDefaultTimeout(STORE_CAP);

// The home's config.toml of the project-layer tests, the four request settings at values a layer can beat.
const HOME =
  'model_reasoning_effort = "low"\nmodel_reasoning_summary = "concise"\nmodel_verbosity = "low"\nservice_tier = "default"\n';

// The lite body under HOME alone, the model the launcher's.
const LITE_BODY = {
  reasoning: { effort: "low", summary: "concise", context: "all_turns" },
  text: { verbosity: "low" },
  include: ["reasoning.encrypted_content"],
  model: "example-lite-model",
};

// The settled keys of a derived body with its model, read off the request.
function settingsUnder(request: ReturnType<typeof deriveRequest>): JsonObject {
  return { ...settingsOf(request), model: String(bodyOf(request).model) };
}

// Measured in the fence on 0.180.0 under gpt-6.3-astra on a written thread (GAPS project-layer): a trusted layer's
// settings win over the home's as the loader merges the layer over it, and the same layer untrusted changes
// nothing. The layers merge before any value is read (`effective_config` in config/src/state.rs), so a home level
// the derive refuses (`ultra`, which Codex accepts and resolves against a catalog the derive lacks) under a trusted
// layer's `high` derives `high`, and refuses only where the layer is untrusted; a layer's `default` clears the
// home's `flex`. The launcher's `--model` masks a layer's `model` on both sides, and the loader's denylist (`profile`
// among it) is stripped before any rule reads the layer.
test("a trusted layer's effort, summary, verbosity and tier settle the body over the home's, a home ultra under a trusted high and a layer default over a home flex included; untrusted it changes nothing; model and the denylist are stripped", async () => {
  const lite = await readFixtureDocument("lite.jsonl");
  const layer =
    'model_reasoning_effort = "high"\nmodel_reasoning_summary = "detailed"\nmodel_verbosity = "high"\nservice_tier = "flex"\n' +
    'model = "other-model"\nprofile = "legacy"\n';
  const settled = (level: string, top = HOME, text = layer) =>
    withPlacement({ "workspace/.codex/config.toml": text }, (laid) => {
      trusting(laid, laid.workspace, level, "", top);

      return settingsUnder(
        deriveRequest(claiming(lite, laid), ownProfile(PROFILE_LITE), GO_ON, laid, RECORDED),
      );
    });
  const layered = {
    ...LITE_BODY,
    reasoning: { effort: "high", summary: "detailed", context: "all_turns" },
    text: { verbosity: "high" },
    service_tier: "flex",
  };

  expect(await settled("untrusted")).toEqual(LITE_BODY);
  expect(await settled("trusted")).toEqual(layered);
  const ultra = HOME.replace('"low"\n', '"ultra"\n');
  expect(await settled("trusted", ultra)).toEqual(layered);
  await expect(settled("untrusted", ultra)).rejects.toThrow(
    /config\.toml sets model_reasoning_effort to "ultra"; Codex resolves ultra against the model/,
  );
  expect(
    await settled("trusted", HOME.replace('"default"\n', '"flex"\n'), 'service_tier = "default"\n'),
  ).toEqual(LITE_BODY);
});

// The layers stack from the project root down (`load_config_layers_state`): a trusted `.hg` root above the tree is
// the project root, its own layer is read first, and its trust entry enables the workspace's layer below it
// (`decision_for_dir` tries the project root after the directory), so both layers' keys settle the body whether
// or not the workspace has an entry of its own.
test("a trusted marker root above the tree is read with its layer and trusts the workspace's layer below it, both layers' keys settling the body", async () => {
  const lite = await readFixtureDocument("lite.jsonl");
  const above = (trustWorkspace: boolean) =>
    withPlacement(
      { "workspace/.codex/config.toml": 'model_reasoning_effort = "high"\n' },
      (laid) => {
        const root = dirname(laid.tree);
        mkdirSync(join(root, ".hg"));
        mkdirSync(join(root, ".codex"));
        writeFileSync(
          join(root, ".codex", "config.toml"),
          'model_reasoning_summary = "detailed"\n',
        );
        const workspace = trustWorkspace
          ? `[projects.${JSON.stringify(laid.workspace)}]\ntrust_level = "trusted"\n`
          : "";
        trusting(laid, root, "trusted", `project_root_markers = [".hg"]\n${workspace}`);

        return settingsUnder(
          deriveRequest(claiming(lite, laid), ownProfile(PROFILE_LITE), GO_ON, laid, RECORDED),
        );
      },
    );
  const both = {
    ...LITE_BODY,
    reasoning: { effort: "high", summary: "detailed", context: "all_turns" },
  };

  expect(await above(true)).toEqual(both);
  expect(await above(false)).toEqual(both);
});

// The loader merges the layers before it deserializes the merged table once (`merge_toml_values`, then
// `effective_config` in config/src/state.rs), so a lower layer's value Codex could not read stands only where no
// higher layer sets the key: a trusted root layer's `model = 123` under the workspace layer's `model = "m"`
// derives, and alone refuses by the root layer's file.
test("a trusted parent layer's unreadable model is replaced by the child layer's string before any key is judged, and refuses only where the child sets none", async () => {
  const lite = await readFixtureDocument("lite.jsonl");
  const outcome = (child: string): Promise<string> =>
    withPlacement({ "workspace/.codex/config.toml": child }, (laid) => {
      const root = dirname(laid.tree);
      mkdirSync(join(root, ".hg"));
      mkdirSync(join(root, ".codex"));
      writeFileSync(join(root, ".codex", "config.toml"), "model = 123\n");
      trusting(laid, root, "trusted", 'project_root_markers = [".hg"]\n');
      const [error] = attempt(() =>
        deriveRequest(claiming(lite, laid), ownProfile(PROFILE_LITE), GO_ON, laid, RECORDED),
      );

      return error === null ? "derived" : (error as Error).message.replace(root, "<root>");
    });

  expect(await outcome('model = "m"\n')).toBe("derived");
  expect(await outcome("# no model\n")).toBe(
    "<root>/.codex/config.toml sets model to 123; Codex reads a string there",
  );
});

// The home's own run table refuses as ExternalRunError whatever a trusted layer sets: a layer's `[features]`, which
// refuses by name as unmeasured, does not stand in front of the home's `[mcp_servers]`, which the derive's callers
// tell apart by its error.
test("the home's run table refuses as ExternalRunError ahead of a trusted layer's refused key", async () => {
  const lite = await readFixtureDocument("lite.jsonl");
  await withPlacement(
    { "workspace/.codex/config.toml": "[features]\nweb_search_request = false\n" },
    (laid) => {
      trusting(laid, laid.workspace, "trusted", '[mcp_servers.docs]\ncommand = "docs-server"\n');
      const [error] = attempt(() =>
        deriveRequest(claiming(lite, laid), ownProfile(PROFILE_LITE), GO_ON, laid, RECORDED),
      );

      expect(error).toBeInstanceOf(ExternalRunError);
      expect((error as ExternalRunError).run).toMatchObject({
        kind: "server",
        file: join(laid.home, "config.toml"),
        key: "mcp_servers",
      });
    },
  );
});

// Measured in the fence (GAPS project-layer): on a written thread with a workspace AGENTS.md, a trusted layer's
// `project_doc_max_bytes` of 9 cuts the document at the byte and its `include_environment_context = false` sends no
// fresh block, while its `responses_api_metadata` entry, on the loader's denylist, never reaches the turn metadata
// the home's entry rides in; untrusted, the project loads no document (its own rule) and the block is sent. A
// layer's zero loads no document over the home's budget.
test("a trusted layer's document budget cuts the workspace AGENTS.md and its environment switch sends no fresh block, its metadata entry stripped while the home's rides; the same layer untrusted loads no document and sends the block", async () => {
  const metadataProfile: Profile = {
    ...PROFILE,
    request: {
      ...PROFILE.request,
      turn: {
        ...PROFILE.request.turn,
        body: {
          ...PROFILE.request.turn.body,
          client_metadata: {
            "x-codex-turn-metadata": JSON.stringify({ turn_id: "t", analytics_enabled: "false" }),
          },
        },
      },
    },
  };
  const documents = (level: string, budget = 9) =>
    withPlacement(
      {
        "workspace/AGENTS.md": "# Example project\n\nAnswer in one line.\n",
        "workspace/.codex/config.toml": `project_doc_max_bytes = ${budget}\ninclude_environment_context = false\n[responses_api_metadata]\nteam = "layer"\n`,
      },
      (laid) => {
        trusting(
          laid,
          laid.workspace,
          level,
          'project_doc_max_bytes = 32768\n[responses_api_metadata]\nowner = "home"\n',
        );
        const request = deriveRequest(stepless(), ownProfile(metadataProfile), GO_ON, laid, NAMED);
        const all = inputOf(request).flatMap(texts);
        const metadata = String(metadataOf(request)["x-codex-turn-metadata"]);

        return {
          agents: all.find((text) => text.startsWith("# AGENTS.md instructions")),
          environment: all.some((text) => text.includes("<environment_context>")),
          homeExtra: metadata.includes('"owner":"home"'),
          layerExtra: metadata.includes("team"),
        };
      },
    );

  expect(await documents("trusted")).toEqual({
    agents: expect.stringContaining("<INSTRUCTIONS>\n# Example\n</INSTRUCTIONS>"),
    environment: false,
    homeExtra: true,
    layerExtra: false,
  });
  expect(await documents("untrusted")).toEqual({
    agents: undefined,
    environment: true,
    homeExtra: true,
    layerExtra: false,
  });
  expect((await documents("trusted", 0)).agents).toBeUndefined();
});

// The layers merge before the home's values are read (`effective_config` in config/src/state.rs), so a home switch
// off its shape under a trusted layer's boolean derives the layer's, and refuses by the home's file only where the
// layer is untrusted.
test("a home switch off its shape derives a trusted layer's boolean over it and refuses by the home's file only where the layer is untrusted", async () => {
  const offShape = (level: string) =>
    withPlacement(
      { "workspace/.codex/config.toml": "include_environment_context = false\n" },
      (laid) => {
        trusting(laid, laid.workspace, level, 'include_environment_context = "no"\n');
        const [error, request] = attempt(() =>
          deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, laid, NAMED),
        );

        return request === null
          ? (error as Error).message.replace(join(laid.home, "config.toml"), "<home>")
          : inputOf(request)
              .flatMap(texts)
              .some((text) => text.includes("<environment_context>"));
      },
    );

  expect(await offShape("trusted")).toBe(false);
  expect(await offShape("untrusted")).toBe(
    '<home> sets include_environment_context to "no"; Codex\'s loader reads boolean there',
  );
});

// Each refusal names the layer's file: the home's measured effect for the instructions keys (a layer's text became
// the base developer item, measured), `ultra`, a level Codex accepts and resolves against the catalog the derive
// lacks, the `priority` tier's, a `model` that is no string (the loader reads one before the launcher's flag masks
// the key), the launcher's own `web_search` and `analytics` a layer can still reach, a forwarded key the fence
// measured in the home alone, and a key the home never forwards, which reaches the fence in the layer's file as
// laid (`approval_policy = "untrusted"` stops 0.180.0 at load).
test("a trusted layer's refusals name its file: the instructions keys, ultra, a priority tier, a model that is no string, the launcher's web_search and analytics, an unmeasured forwarded key and an unforwarded key", async () => {
  const lite = await readFixtureDocument("lite.jsonl");
  const refusal = (text: string, home = HOME) =>
    withPlacement({ "workspace/.codex/config.toml": text }, (laid) => {
      trusting(laid, laid.workspace, "trusted", "", home);
      const [error] = attempt(() =>
        deriveRequest(claiming(lite, laid), ownProfile(PROFILE_LITE), GO_ON, laid, RECORDED),
      );

      return (error as Error).message.replace(
        join(laid.workspace, ".codex", "config.toml"),
        "<layer>",
      );
    });
  const announced = "Codex then takes the model's base instructions from it";

  expect(await refusal('instructions = "Answer in verse."\n')).toStartWith(
    `<layer> sets instructions; ${announced}`,
  );
  expect(await refusal('model_instructions_file = "prompt.md"\n')).toStartWith(
    `<layer> sets model_instructions_file; ${announced}`,
  );
  expect(await refusal("instructions = 123\n")).toStartWith(
    "<layer> sets instructions to 123; Codex's loader reads",
  );
  // The file's text comes before the key's (`base_instructions.or(file).or(cfg.instructions)`, core/src/config/mod.rs):
  // a trusted layer's file key over the home's `instructions` is the one the refusal names.
  expect(
    await refusal('model_instructions_file = "prompt.md"\n', 'instructions = "Home."\n'),
  ).toStartWith(`<layer> sets model_instructions_file; ${announced}`);
  expect(await refusal('model_reasoning_effort = "ultra"\n')).toStartWith(
    '<layer> sets model_reasoning_effort to "ultra"; Codex resolves ultra against the model',
  );
  expect(await refusal('service_tier = "fast"\n')).toStartWith(
    '<layer> sets service_tier = "fast"; Codex sends priority where the model',
  );
  expect(await refusal("model = 123\n")).toBe(
    "<layer> sets model to 123; Codex reads a string there",
  );
  const launcherKeys: [string, string][] = [
    ['web_search = "live"\n', "web_search"],
    ["[analytics]\nenabled = true\n", "analytics"],
  ];
  for (const [text, key] of launcherKeys) {
    expect(await refusal(text), key).toBe(
      `<layer> sets ${key} in a project layer, over the launcher's own ${key}, which no fenced run measured, so use --live`,
    );
  }
  const unmeasured: [string, string][] = [
    ["[features]\nfast_mode = false\n", "features"],
    ["model_context_window = 1000\n", "model_context_window"],
  ];
  for (const [text, key] of unmeasured) {
    expect(await refusal(text), key).toBe(
      `<layer> sets ${key} in a project layer, which no fenced run measured there (the home's config.toml alone was), so use --live`,
    );
  }
  expect(await refusal("[skills]\nmax_context_tokens = 500\n")).toBe(
    "<layer> sets skills.max_context_tokens in a project layer, which no fenced run measured there (the home's config.toml alone was), so use --live",
  );
  expect(await refusal('approval_policy = "untrusted"\n')).toBe(
    "<layer> sets approval_policy in a project layer, which reaches the fence with the tree where the home's approval_policy is not forwarded, unmeasured, so use --live",
  );
});

// The loader merges a layer's `[skills]` table over the home's key by key (`merge_toml_values`), so a trusted
// layer's `include_instructions = false` hides the listing as the home's does (measured at 0.180.0, GAPS
// project-layer) while the home's `max_context_tokens` beside it still reads; the same layer untrusted leaves the
// switch on, so the listing itself goes where the workspace's differs from the stored one. A window opened anew
// renders every section absent (`render_full`), so the switch leaves the listing's part out with nothing in its
// place, where the untrusted control lists. A home `skills = []` or `skills = false` under the layer's table reads
// as the table alone (`merge_toml_values_at_path`); the library's own merge wrote the table's keys onto the array.
test("a trusted layer's skills.include_instructions = false hides the listing over the home's skills table, on a window opened anew too and over a home skills value that is no table; untrusted over the home's table it sends the listing", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const skillsBlocks = (
    level: string,
    started = document,
    home = "[skills]\nmax_context_tokens = 9000\n",
  ) =>
    withPlacement(
      { "workspace/.codex/config.toml": "[skills]\ninclude_instructions = false\n" },
      async (laid) => {
        trusting(laid, laid.workspace, level, home, "");
        const request = await requestFor(
          started,
          PROFILE,
          { type: "user", text: "Hi." },
          laid,
          RECORDED,
        );

        return (request.messages ?? [])
          .filter((message) => message.origin?.from === "injected")
          .flatMap((message) =>
            message.parts.flatMap((part) =>
              part.type === "text" &&
              part.origin?.from === "injected" &&
              String(part.origin.kind).includes("skills")
                ? [[part.origin.kind, part.text.split("\n")[1]]]
                : [],
            ),
          );
      },
    );

  expect(await skillsBlocks("trusted")).toEqual([
    ["skills_instructions", "## Host skills update"],
    ["selected_skills", "## Skills update"],
  ]);
  expect(await skillsBlocks("untrusted")).toEqual([["skills_instructions", "## Skills"]]);
  expect(await skillsBlocks("trusted", fresh())).toEqual([]);
  expect(await skillsBlocks("untrusted", fresh())).toEqual([["skills_instructions", "## Skills"]]);
  for (const home of ["skills = []\n", "skills = false\n"]) {
    expect(await skillsBlocks("trusted", fresh(), home), home).toEqual([]);
  }
});

// Measured on 0.180.0 in a container fence, the trusted layer against the same layer untrusted (GAPS project-layer):
// a layer's `include_environment_context_time = false` sent the environment block without its date and timezone
// lines, `model_auto_compact_token_limit = 1` drew the compaction request, and `compact_prompt` beside it was that
// request's text; `personality` and the collaboration switch moved nothing at those inputs from the layer or the
// home. The derive reads each off the merged table as it reads the home's key (a layer's `none` meets the home's
// refusal, named by the layer's file); under the control the stored block stands and none goes.
test("a trusted layer's time switch, compaction limit and prompt settle the request as the home's do, personality and the collaboration switch derive, a layer's none refuses by its file, untrusted changes nothing", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const under = (level: string, layer: string) =>
    withPlacement({ "workspace/.codex/config.toml": layer }, async (laid) => {
      trusting(laid, laid.workspace, level, "", "");
      const request = await requestFor(
        document,
        PROFILE,
        { type: "user", text: "Go on." },
        laid,
        RECORDED,
      );

      // The laid root differs between two placements, so the skills roots it names are read under one name.
      const root = dirname(laid.home);
      const input = inputOf(request);

      return {
        environment: injectedTexts(request, "environment_context").join("\n"),
        items: input.map((item) => [
          item.role,
          ...texts(item).map((text) => text.replaceAll(root, "<root>")),
        ]),
        last: firstText(input.at(-1)),
      };
    });
  const timeOff = "include_environment_context_time = false\n";
  const compaction =
    'model_auto_compact_token_limit = 1\ncompact_prompt = "Layer compact prompt."\n';
  const removed = 'personality = "friendly"\ninclude_collaboration_mode_instructions = false\n';

  const timeless = (await under("trusted", timeOff)).environment;
  expect(timeless).toContain('<current_date status="unavailable" />');
  expect(timeless).not.toContain("<timezone>");
  expect((await under("untrusted", timeOff)).environment).toBe("");
  expect((await under("trusted", compaction)).last).toBe("Layer compact prompt.");
  expect((await under("untrusted", compaction)).last).toBe("Go on.");
  expect(await under("trusted", removed)).toEqual(await under("untrusted", removed));
  await expect(under("trusted", 'personality = "none"\n')).rejects.toThrow(
    /workspace\/\.codex\/config\.toml sets personality = "none"; Codex strips the Personality section/,
  );
});

// The loader folds the home's table through each trusted layer in order (`effective_config` in config/src/state.rs
// over `merge_toml_values`): a layer's `[skills]` table merges key by key, so the home's `max_context_tokens = 1`
// stands under a trusted layer's `include_instructions = true` and the listing refuses by that budget as with no
// layer; a root layer's `skills = false` between them replaces the home's table whole, so the workspace's table above
// it carries no budget and the listing derives under Codex's own; the wide budget is the control.
test("a trusted layer's skills table keeps the home's budget beside it, and a root layer replacing the table drops it, as the loader folds the layers in order", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const lastText = (budget: number, root?: string) =>
    withPlacement(
      { "workspace/.codex/config.toml": "[skills]\ninclude_instructions = true\n" },
      async (laid) => {
        const parent = dirname(laid.tree);
        if (root !== undefined) {
          mkdirSync(join(parent, ".hg"));
          mkdirSync(join(parent, ".codex"));
          writeFileSync(join(parent, ".codex", "config.toml"), root);
        }
        const markers = root === undefined ? "" : 'project_root_markers = [".hg"]\n';
        const rootTrust =
          root === undefined
            ? ""
            : `[projects.${JSON.stringify(parent)}]\ntrust_level = "trusted"\n`;
        trusting(
          laid,
          laid.workspace,
          "trusted",
          `${markers}[skills]\nmax_context_tokens = ${budget}\n${rootTrust}`,
          "",
        );
        const request = await requestFor(
          document,
          PROFILE,
          { type: "user", text: "Go on." },
          laid,
          RECORDED,
        );

        return firstText(inputOf(request).at(-1));
      },
    );

  await expect(lastText(5000)).resolves.toBe("Go on.");
  await expect(lastText(1)).rejects.toThrow(
    "against the 1 Codex gives it (skills.max_context_tokens); Codex then omits rows",
  );
  await expect(lastText(1, "skills = false\n")).resolves.toBe("Go on.");
});
