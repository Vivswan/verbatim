// The bundled catalog as `codex debug models --bundled` prints it (models.json in the codex source): the fields the
// readers hold it to, and the entry the profile keeps of the model it is built under. The field names
// (`supported_reasoning_levels[].effort`, `default_reasoning_level`) are the binary's own, which nothing in this
// repository enforces, so a renamed field shows here before it shows as a profile with no levels.

import { expect, setDefaultTimeout, test } from "bun:test";
import {
  catalogExemplar,
  codexCatalogOf,
  freshRuntime,
} from "../../../../src/harnesses/codex/launch/catalog.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const LEVELS = [
  { effort: "low", description: "Fast responses with lighter reasoning" },
  { effort: "medium", description: "Balances speed and reasoning depth" },
  { effort: "high", description: "Greater reasoning depth" },
  { effort: "xhigh", description: "Extra high reasoning depth" },
];
const LITE_ENTRY = {
  slug: "gpt-9-lite",
  visibility: "list",
  use_responses_lite: true,
  priority: 1,
  supported_reasoning_levels: [],
};
const SHORT_ENTRY = {
  slug: "gpt-9",
  visibility: "hide",
  use_responses_lite: false,
  priority: 3,
  supported_reasoning_levels: [{ effort: "medium" }],
  default_reasoning_level: "medium",
};
const CATALOG = {
  models: [
    {
      slug: "gpt-9-plain",
      visibility: "list",
      use_responses_lite: false,
      priority: 2,
      supported_reasoning_levels: LEVELS,
      default_reasoning_level: "medium",
      context_window: 272000,
    },
    LITE_ENTRY,
    SHORT_ENTRY,
  ],
};
const PLAIN_EXEMPLAR = {
  slug: "gpt-9-plain",
  supported_reasoning_levels: [
    { effort: "low" },
    { effort: "medium" },
    { effort: "high" },
    { effort: "xhigh" },
  ],
  default_reasoning_level: "medium",
};

test(
  "the printed catalog is read at the boundary: text that is no JSON, an entry short of a field, an empty list, or a level without its effort " +
    "is refused as not its catalog, and the fields past the schema (an entry's prose among them) are dropped",
  () => {
    expect(codexCatalogOf(JSON.stringify(CATALOG))).toEqual({
      models: [
        {
          slug: "gpt-9-plain",
          visibility: "list",
          use_responses_lite: false,
          priority: 2,
          supported_reasoning_levels: PLAIN_EXEMPLAR.supported_reasoning_levels,
          default_reasoning_level: "medium",
        },
        LITE_ENTRY,
        SHORT_ENTRY,
      ],
    });
    expect(() => codexCatalogOf('{"models":[]}')).toThrow("is not its catalog");
    expect(() => codexCatalogOf('{"models":[{"slug":"gpt-9"}]}')).toThrow("is not its catalog");
    expect(() => codexCatalogOf("not json")).toThrow("is not its catalog");
    const unnamed = JSON.stringify({
      models: [{ ...CATALOG.models[1], supported_reasoning_levels: [{ level: "low" }] }],
    });
    expect(() => codexCatalogOf(unnamed)).toThrow("is not its catalog");
  },
);

test("the catalog exemplar of a model is its slug, its efforts in the catalog's order without their prose, and its default, each where the entry has it; a string no entry resolves keeps its slug with no level", () => {
  const catalog = codexCatalogOf(JSON.stringify(CATALOG));
  expect(catalogExemplar(catalog, "gpt-9-plain")).toEqual(PLAIN_EXEMPLAR);
  expect(catalogExemplar(catalog, "gpt-9-lite")).toEqual({
    slug: "gpt-9-lite",
    supported_reasoning_levels: [],
  });
  // A string no entry resolves keeps its own slug and lists no level, as Codex's metadata for it does.
  expect(catalogExemplar(catalog, "example-model")).toEqual({
    slug: "example-model",
    supported_reasoning_levels: [],
  });
});

// Codex resolves a string to its metadata as the models manager does (`find_model_from_candidates`, manager.rs):
// the entry whose slug is the longest prefix of the string, else, for `namespace/model` with one namespace of
// letters, digits, `_` and `-`, the longest prefix of the part after the slash; the exemplar follows the same
// resolution, so a dated or namespaced string gets the entry Codex gives it.
test("a string resolves to the entry whose slug is its longest prefix, or, under one provider namespace, the suffix's; a shorter prefix loses, two namespaces or an odd one resolve to no entry", () => {
  const catalog = codexCatalogOf(JSON.stringify(CATALOG));
  expect(catalogExemplar(catalog, "gpt-9-plain-2026")).toEqual(PLAIN_EXEMPLAR);
  expect(catalogExemplar(catalog, "example/gpt-9-plain")).toEqual(PLAIN_EXEMPLAR);
  expect(catalogExemplar(catalog, "gpt-9-x")).toEqual({
    slug: "gpt-9",
    supported_reasoning_levels: [{ effort: "medium" }],
    default_reasoning_level: "medium",
  });
  expect(catalogExemplar(catalog, "a/b/gpt-9-plain")).toEqual({
    slug: "a/b/gpt-9-plain",
    supported_reasoning_levels: [],
  });
  expect(catalogExemplar(catalog, "ex ample/gpt-9-plain")).toEqual({
    slug: "ex ample/gpt-9-plain",
    supported_reasoning_levels: [],
  });
  expect(catalogExemplar(catalog, "/gpt-9-plain")).toEqual({
    slug: "/gpt-9-plain",
    supported_reasoning_levels: [],
  });
  expect(catalogExemplar(catalog, "gpt-8")).toEqual({
    slug: "gpt-8",
    supported_reasoning_levels: [],
  });
});

// A fresh thread's multi-agent runtime (`multi_agent_version_for_model`, config/mod.rs): the entry's
// `multi_agent_version`, the features' v1 where the entry names none or null; the field is read as the closed set
// Codex deserializes, so a value outside it refuses the catalog with the rest of the shape.
test("a fresh thread's runtime is the entry's multi_agent_version, v1 where the entry names none or null or no entry resolves, and a value outside the set refuses the catalog", () => {
  const catalog = codexCatalogOf(
    JSON.stringify({
      models: [
        { ...SHORT_ENTRY, multi_agent_version: "v2" },
        { ...LITE_ENTRY, multi_agent_version: null },
        CATALOG.models[0],
      ],
    }),
  );
  const runtimeOf = (model: string) => freshRuntime(catalogExemplar(catalog, model));

  expect(catalogExemplar(catalog, "gpt-9")).toEqual({
    slug: "gpt-9",
    supported_reasoning_levels: [{ effort: "medium" }],
    default_reasoning_level: "medium",
    multi_agent_version: "v2",
  });
  expect(runtimeOf("gpt-9")).toBe("v2");
  expect(runtimeOf("gpt-9-lite")).toBe("v1");
  expect(runtimeOf("gpt-9-plain")).toBe("v1");
  expect(runtimeOf("example-model")).toBe("v1");
  expect(() =>
    codexCatalogOf(JSON.stringify({ models: [{ ...SHORT_ENTRY, multi_agent_version: "v9" }] })),
  ).toThrow("is not its catalog");
});
