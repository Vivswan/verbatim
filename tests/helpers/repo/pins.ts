// The pins file at the boundary: an object of harness name to pin, a pin the version the tiers run the harness at
// and its families of model strings beyond the probe name, which every pin carries and none lists. A family is a
// named, ordered, non-empty list: its first member is the string the release tier builds (the pick rule
// CONTRIBUTING.md states beside the pins), and the nightly builds every member; what places a string in a family is
// the pins' own business, read here as given. The schema holds the shape, the probe name's exclusion included (its
// one error, "must NOT be valid", is spelled out as the rule); a string under two families is refused by name, since
// no schema keyword reads across them; each name and version is then a reference in the CLI grammar that names a
// plug-in. Anything else is refused at its path before a binary is fetched, a matrix printed, or a pin moved: both
// tiers, scripts/pins_matrix.ts and scripts/bump_pins.ts read the file through here, and a message names the file as
// its caller does. The cells a pin's run fans out into, one job of the release gate each, are read here too
// (`cellsOf`), so the matrix, the pin bump's job count and the tier's run agree on them.
import Ajv2020 from "ajv/dist/2020.js";
import { cartesianProduct, countBy, findKey, identity } from "es-toolkit";
import pointer from "json-pointer";
import { declaredProvider } from "../../../src/api/profile/harnesses.ts";
import type { Harness } from "../../../src/harnesses/contract/harness/harness.ts";
import { harnessNamed } from "../../../src/harnesses/contract/harness/registry.ts";
import {
  parseHarnessRef,
  printHarnessRef,
} from "../../../src/harnesses/contract/records/records.ts";
import { PROBE_MODEL, type ProfileKey } from "../../../src/profile/store/records.ts";

/** One family of model strings, in the pins' order: the first member is the string the release tier builds, and the nightly builds every member. */
export interface Family {
  readonly name: string;
  readonly members: readonly [string, ...string[]];
}

/** One pin: the plug-in, the version the tiers run it at, and its families of model strings beyond the probe name, in the file's order. */
export interface Pin {
  readonly plugin: Harness;
  readonly version: string;
  readonly families: readonly Family[];
}

/**
 * One cell of a matrix, one job of the release gate: the harness, the model string its run is under, and the
 * provider identity the plug-in declares where the run goes under one; absent, the launcher's own. The keys are the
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

/** The file's shape: harness name to version and families by name, each a non-empty list of strings with text, none the probe name. */
interface PinsFile {
  readonly [name: string]: {
    readonly version: string;
    readonly models: { readonly [family: string]: readonly [string, ...string[]] };
  };
}

// A model string: text, never the probe name.
const MODEL = { type: "string", minLength: 1, not: { const: PROBE_MODEL } } as const;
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
        additionalProperties: { type: "array", items: MODEL, minItems: 1, uniqueItems: true },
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

/**
 * One pin from its parts, the pair held to the CLI's reference grammar; the nightly's bump holds a moved pin to it.
 *
 * @throws {Error} the pair is not a reference in the CLI grammar, or the name is no plug-in's
 */
export function pinOf(name: string, version: string, families: readonly Family[]): Pin {
  parseHarnessRef(printHarnessRef({ name, version }));

  return { plugin: harnessNamed(name), version, families };
}

/** Every string the families carry, family by family in the file's order, each family's members in theirs. */
export function modelsOf(families: readonly Family[]): string[] {
  return families.flatMap((family) => family.members);
}

/** Every model string a pin lists, family by family in the file's order, each family's release string first: what a page lists and the nightly builds. */
export function pinnedModels(pin: Pin): string[] {
  return modelsOf(pin.families);
}

/** Each family's release string, its first member, in the file's order: what the release tier builds beyond the probe name. */
export function releaseModels(pin: Pin): string[] {
  return pin.families.map((family) => family.members[0]);
}

/**
 * The cells of a pin's run under `models`, in order: the probe name under the launcher's own route, the harness's own
 * run, then each string under the launcher's own route and under each provider identity the plug-in declares, the
 * string's run per route. The release gate fans out the release strings this way, the nightly every string.
 */
export function cellsOf(pin: Pin, models: readonly string[]): Cell[] {
  const harness = pin.plugin.name;
  const routes = [undefined, ...(pin.plugin.providers ?? []).map((provider) => provider.id)];
  const strings = cartesianProduct(models, routes).map(
    ([model, provider]): Cell =>
      provider === undefined ? { harness, model } : { harness, model, provider },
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
 * empty), else one the plug-in declares. The probe name's run is the launcher's own alone, so a provider beside it
 * refuses. The tier and the release gate's cache key read a route by this one rule, each naming its own diagnostic.
 *
 * @throws {Error} a provider named beside the probe name, or one the plug-in does not declare
 */
export function routeOfRun(
  pin: Pin,
  model: string,
  provider: string | undefined,
): string | undefined {
  if (provider === undefined || provider === "") return undefined;
  if (model === PROBE_MODEL) {
    throw new Error(
      `the probe name's run is the launcher's own; no provider ${provider} beside it`,
    );
  }

  return declaredProvider(pin.plugin, provider);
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

// A harness's families in the file's order, every string under one of them once.
function familiesOf(name: string, models: PinsFile[string]["models"]): Family[] {
  const families = Object.entries(models).map(
    ([family, members]): Family => ({ name: family, members }),
  );
  const twice = findKey(countBy(modelsOf(families), identity), (count) => count > 1);
  if (twice !== undefined) {
    throw new Error(`the pins file lists ${JSON.stringify(twice)} twice for ${name}`);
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
function spelledFamilies(pin: Pin): Record<string, readonly string[]> {
  return Object.fromEntries(pin.families.map((family) => [family.name, family.members]));
}

/** The pins as the file spells them, one line per harness: biome spaces each line and breaks one past its width, and the newline after the brace keeps the file expanded whatever its length. */
export function printPins(pins: readonly Pin[]): string {
  const lines = pins.map(
    (pin) =>
      `  ${JSON.stringify(pin.plugin.name)}: ${JSON.stringify({ version: pin.version, models: spelledFamilies(pin) })}`,
  );

  return `{\n${lines.join(",\n")}\n}\n`;
}
