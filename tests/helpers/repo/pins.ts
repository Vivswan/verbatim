// The pins file at the boundary: an object of harness name to pin, a pin the version the tiers run the harness at
// and its families of model strings beyond the probe name, which every pin carries and none lists. A family is
// named, runs under one route (the `provider` identity the plug-in declares, else the launcher's own), and holds an
// ordered, non-empty list of `members`: the first is the string the release tier builds (the pick rule
// CONTRIBUTING.md states beside the pins), and the nightly builds every member; what places a string in a family is
// the pins' own business, read here as given, and a string runs under two routes by standing in two families. The
// schema holds the shape, the probe name's exclusion included (its one error, "must NOT be valid", is spelled out as
// the rule); a string twice under one route is refused by name, since no schema keyword reads across families; each
// name and version is then a reference in the CLI grammar that names a plug-in, and each route one the plug-in
// declares, as `profile build --provider` holds it. Anything else is refused at its path before a binary is fetched,
// a matrix printed, or a pin moved: both tiers, scripts/pins_matrix.ts and scripts/bump_pins.ts read the file through
// here, and a message names the file as its caller does. The cells a pin's run fans out into, one job of the release
// gate each, one per member under its family's route, are read here too (`cellsOf`), so the matrix, the pin bump's
// job count and the tier's run agree on them.
import Ajv2020 from "ajv/dist/2020.js";
import { countBy, findKey, identity, uniq } from "es-toolkit";
import pointer from "json-pointer";
import { declaredProvider } from "../../../src/api/profile/harnesses.ts";
import type { Harness } from "../../../src/harnesses/contract/harness/harness.ts";
import { harnessNamed } from "../../../src/harnesses/contract/harness/registry.ts";
import {
  parseHarnessRef,
  printHarnessRef,
} from "../../../src/harnesses/contract/records/records.ts";
import { PROBE_MODEL, type ProfileKey } from "../../../src/profile/store/records.ts";

/** A family as the file spells it: the provider identity its members run under where it names one (absent, the launcher's own), and its members in the pins' order, the first the string the release tier builds. */
interface FamilyEntry {
  readonly provider?: string;
  readonly members: readonly [string, ...string[]];
}

/** One family of model strings under one route, by name. */
export interface Family extends FamilyEntry {
  readonly name: string;
}

/** One pin: the plug-in, the version the tiers run it at, and its families of model strings beyond the probe name, in the file's order. */
export interface Pin {
  readonly plugin: Harness;
  readonly version: string;
  readonly families: readonly Family[];
}

/**
 * One cell of a matrix, one job of the release gate: the harness, the model string its run is under, and the
 * provider identity its family names where the run goes under one; absent, the launcher's own. The keys are the
 * ones release-gate.yml's e2e job reads from the matrix.
 */
export interface Cell {
  readonly harness: string;
  readonly model: string;
  readonly provider?: string;
}

/** What a page names as a pinned harness's model strings beyond the probe name: the strings, or why none could be read. */
export type ModelsReading =
  | { readonly models: readonly string[]; readonly failure?: never }
  | { readonly models?: never; readonly failure: string };

/** The file's shape: harness name to version and families by name, each its route where it names one and a non-empty list of strings with text, none the probe name. */
interface PinsFile {
  readonly [name: string]: {
    readonly version: string;
    readonly models: { readonly [family: string]: FamilyEntry };
  };
}

// A model string: text, never the probe name.
const MODEL = { type: "string", minLength: 1, not: { const: PROBE_MODEL } } as const;
// A provider identity: text; which text is the plug-in's to say.
const PROVIDER = { type: "string", minLength: 1 } as const;
// A family's name is one kebab word, so the object's key order is the file's.
const FAMILY_NAME = "^[a-z][a-z0-9-]*$";
const SCHEMA = {
  type: "object",
  additionalProperties: {
    type: "object",
    required: ["version", "models"],
    additionalProperties: false,
    properties: {
      version: { type: "string" },
      models: {
        type: "object",
        propertyNames: { pattern: FAMILY_NAME },
        additionalProperties: {
          type: "object",
          required: ["members"],
          additionalProperties: false,
          properties: {
            provider: PROVIDER,
            members: { type: "array", items: MODEL, minItems: 1, uniqueItems: true },
          },
        },
      },
    },
  },
} as const;
const validateShape = new Ajv2020({ allErrors: false }).compile<PinsFile>(SCHEMA);
// The keyword behind the probe name's exclusion, whose own message says nothing of the rule.
const PROBE_KEYWORD = "not";

/** The variable release-gate.yml's e2e job sets from each key of its cell, which the tier reads the cell back from (tests/e2e/helpers/tier.ts); the provider's is empty under the launcher's own route. */
export const CELL_VARIABLES: Readonly<Record<keyof Cell, string>> = {
  harness: "VERBATIM_E2E_HARNESS",
  model: "VERBATIM_E2E_MODEL",
  provider: "VERBATIM_E2E_PROVIDER",
};

// A family's route held to the plug-in as the CLI holds `--provider`: not the launcher's own identity, which a
// family names by naming none, and one the plug-in declares (declaredProvider refuses any other by name).
function checkRoute(plugin: Harness, family: Family): void {
  if (family.provider === undefined) return;
  if (family.provider === plugin.ownProvider) {
    throw new Error(
      `the pins file names ${family.provider} for ${plugin.name}'s ${family.name} family, the launcher's own identity, which a family runs under when it names none`,
    );
  }

  declaredProvider(plugin, family.provider);
}

/**
 * One pin from its parts, the pair held to the CLI's reference grammar and each family's route to the plug-in's
 * declared identities; the nightly's bump holds a moved pin to it.
 *
 * @throws {Error} the pair is not a reference in the CLI grammar, the name is no plug-in's, or a family names a
 *   provider the plug-in declares none of, or its launcher's own identity
 */
export function pinOf(name: string, version: string, families: readonly Family[]): Pin {
  parseHarnessRef(printHarnessRef({ name, version }));

  const plugin = harnessNamed(name);
  for (const family of families) checkRoute(plugin, family);

  return { plugin, version, families };
}

/** Every string the families carry, once each, family by family in the file's order, each family's members in theirs. */
export function modelsOf(families: readonly Family[]): string[] {
  return uniq(families.flatMap((family) => family.members));
}

/** Every model string a pin lists, once each, family by family in the file's order, each family's release string first: what a page lists and the nightly builds. */
export function pinnedModels(pin: Pin): string[] {
  return modelsOf(pin.families);
}

/** A family's release string alone, its first member: what the release tier builds of it. */
export function releaseMembers(family: Family): readonly string[] {
  return [family.members[0]];
}

/** A family's every member: what the nightly builds of it. */
export function allMembers(family: Family): readonly string[] {
  return family.members;
}

/**
 * The cells of a pin's run, in order: the probe name under the launcher's own route, the harness's own run, then
 * the members `listed` picks of each family, each under the family's route. The release gate fans out each family's
 * release string this way, the nightly every member.
 */
export function cellsOf(pin: Pin, listed: (family: Family) => readonly string[]): Cell[] {
  const harness = pin.plugin.name;
  const strings = pin.families.flatMap((family) =>
    listed(family).map(
      (model): Cell =>
        family.provider === undefined
          ? { harness, model }
          : { harness, model, provider: family.provider },
    ),
  );

  return [{ harness, model: PROBE_MODEL }, ...strings];
}

/** The profile key a cell's run builds: the harness at `version`, its binary's, the cell's model, and its provider where it names one. */
export function keyOfCell(cell: Cell, version: string): ProfileKey {
  return { ...cell, harness: { name: cell.harness, version } };
}

/**
 * The pin of the harness `name` among `pins`; `file` names the pins file in the refusal.
 *
 * @throws {Error} the file pins no harness `name`
 */
export function pinnedHarness(pins: readonly Pin[], name: string, file: string): Pin {
  const pin = pins.find((entry) => entry.plugin.name === name);
  if (pin === undefined) throw new Error(`${file} does not pin ${name}`);

  return pin;
}

/**
 * The run `model` names under `pin`: the probe name, which every pin carries, or a string the pin lists; `file` names
 * the pins file in the refusal.
 *
 * @throws {Error} the pin lists no such string
 */
export function listedRun(pin: Pin, model: string, file: string): string {
  if (model !== PROBE_MODEL && !pinnedModels(pin).includes(model)) {
    throw new Error(`${file} lists no ${JSON.stringify(model)} for ${pin.plugin.name}`);
  }

  return model;
}

/**
 * The pin of the harness `name` among `pins`, held to a run `model` names, the two readings above in one: the
 * release gate's cache key reads a run by this rule, the tier by each half under its own variable's name.
 *
 * @throws {Error} the file pins no harness `name`, or its pin lists no such string
 */
export function pinForRun(pins: readonly Pin[], name: string, model: string, file: string): Pin {
  const pin = pinnedHarness(pins, name, file);
  listedRun(pin, model, file);

  return pin;
}

/**
 * The provider identity a run `model` of `pin` is under: none for the launcher's own route (`provider` absent or
 * empty), else one the plug-in declares; either way a route a family listing the string runs under. The probe
 * name's run is the launcher's own alone, so a provider beside it refuses. The tier and the release gate's cache key
 * read a route by this one rule, each naming its own diagnostic.
 *
 * @throws {Error} a provider named beside the probe name, one the plug-in does not declare, or a route no family
 *   listing the string runs under
 */
export function routeOfRun(
  pin: Pin,
  model: string,
  provider: string | undefined,
): string | undefined {
  const named = provider === undefined || provider === "" ? undefined : provider;
  if (model === PROBE_MODEL) {
    if (named === undefined) return undefined;

    throw new Error(`the probe name's run is the launcher's own; no provider ${named} beside it`);
  }

  const route = declaredProvider(pin.plugin, named);
  const listed = pin.families.some(
    (family) => family.provider === route && family.members.includes(model),
  );
  if (!listed) {
    const routes = pin.families
      .filter((family) => family.members.includes(model))
      .map((family) => family.provider ?? "the launcher's own route");

    throw new Error(
      `${pin.plugin.name}'s ${JSON.stringify(model)} runs under ${routes.join(", ")}, not ${route ?? "the launcher's own route"}`,
    );
  }

  return route;
}

// The first schema error as the file's reader reads it: the probe name's exclusion by the rule, every other at its path.
function offSchema(): string {
  const [first] = validateShape.errors ?? [];
  const path = first?.instancePath ?? "";
  if (first?.keyword === PROBE_KEYWORD) {
    const [name = ""] = pointer.parse(path);

    return `the pins file lists the probe name ${PROBE_MODEL} for ${name}, which every pin carries`;
  }

  const where = path === "" ? "" : ` at ${path}`;

  return `the pins file is not an object of harness name to pin${where}: ${first?.message ?? "schema"}`;
}

// A harness's families in the file's order, every string once under each route it runs under.
function familiesOf(name: string, models: PinsFile[string]["models"]): Family[] {
  const families = Object.entries(models).map(
    ([family, entry]): Family => ({ name: family, ...entry }),
  );
  const runs = families.flatMap((family) =>
    family.members.map((model) => JSON.stringify([family.provider ?? null, model])),
  );
  const twice = findKey(countBy(runs, identity), (count) => count > 1);
  if (twice !== undefined) {
    const [route, model] = JSON.parse(twice) as [string | null, string];
    const under = route === null ? "the launcher's own route" : route;
    throw new Error(
      `the pins file lists ${JSON.stringify(model)} twice under ${under} for ${name}`,
    );
  }

  return families;
}

/**
 * The pins a file's text names, in its order.
 *
 * @throws {Error} the text is off the schema, named at its path, a string is listed twice for a harness, or `pinOf`
 *   refuses a pin
 */
export function pinsOf(text: string): Pin[] {
  const parsed: unknown = JSON.parse(text);
  if (!validateShape(parsed)) throw new Error(offSchema());

  return Object.entries(parsed).map(([name, pin]) =>
    pinOf(name, pin.version, familiesOf(name, pin.models)),
  );
}

// A pin's families as the file spells them, by name.
function spelledFamilies(pin: Pin): Record<string, FamilyEntry> {
  return Object.fromEntries(
    pin.families.map(({ name, ...entry }): [string, FamilyEntry] => [name, entry]),
  );
}

/** The pins as the file spells them, one line per harness: biome spaces each line and breaks one past its width, and the newline after the brace keeps the file expanded whatever its length. */
export function printPins(pins: readonly Pin[]): string {
  const lines = pins.map(
    (pin) =>
      `  ${JSON.stringify(pin.plugin.name)}: ${JSON.stringify({ version: pin.version, models: spelledFamilies(pin) })}`,
  );

  return `{\n${lines.join(",\n")}\n}\n`;
}
