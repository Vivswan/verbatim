// The pins file at the boundary: an object of harness name to pin, a pin the version the tiers run the harness at
// and its families of model strings beyond the probe name, which every pin carries and none lists. A family is one
// request shape: the `release` string the release tier builds, and the `nightly` strings the nightly builds beside
// it. The schema holds the shape, the probe name's exclusion included (its one error, "must NOT be valid", is
// spelled out as the rule); a string under two families, or under both keys of one, is refused by name, since no
// schema keyword reads across them; each name and version is then a reference in the CLI grammar that names a
// plug-in. Anything else is refused at its path before a binary is fetched, a matrix printed, or a pin moved: both
// tiers, scripts/pins_matrix.ts and scripts/bump_pins.ts read the file through here, and a message names the file as
// its caller does.
import Ajv2020 from "ajv/dist/2020.js";
import pointer from "json-pointer";
import {
  type Harness,
  parseHarnessRef,
  printHarnessRef,
} from "../../../src/harnesses/contract/records.ts";
import { harnessNamed } from "../../../src/harnesses/contract/registry.ts";
import { PROBE_MODEL } from "../../../src/profile/store/records.ts";

/** One family of model strings, one request shape: the string the release tier builds, and the rest, which the nightly builds beside it. */
export interface Family {
  readonly name: string;
  readonly release: string;
  readonly nightly: readonly string[];
}

/** One pin: the plug-in, the version the tiers run it at, and its families of model strings beyond the probe name, in the file's order. */
export interface Pin {
  readonly plugin: Harness;
  readonly version: string;
  readonly families: readonly Family[];
}

/** What a page names as a pinned harness's model strings beyond the probe name: the strings, or why none could be read. */
export type ModelsReading =
  | { readonly models: readonly string[]; readonly failure?: never }
  | { readonly models?: never; readonly failure: string };

/** A family as the file spells it: its release string, and its nightly strings. */
interface FamilyEntry {
  readonly release: string;
  readonly nightly: readonly string[];
}

/** The file's shape: harness name to version and families by name, each string with text and none the probe name. */
interface PinsFile {
  readonly [name: string]: {
    readonly version: string;
    readonly models: { readonly [family: string]: FamilyEntry };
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
        additionalProperties: {
          type: "object",
          required: ["release", "nightly"],
          additionalProperties: false,
          properties: {
            release: MODEL,
            nightly: { type: "array", items: MODEL, uniqueItems: true },
          },
        },
      },
    },
  },
} as const;
const validateShape = new Ajv2020({ allErrors: false }).compile<PinsFile>(SCHEMA);
// The keyword behind the probe name's exclusion, whose own message says nothing of the rule.
const PROBE_KEYWORD = "not";

/**
 * One pin from its parts, the pair held to the CLI's reference grammar; the nightly's bump holds a moved pin to it.
 *
 * @throws {Error} the pair is not a reference in the CLI grammar, or the name is no plug-in's
 */
export function pinOf(name: string, version: string, families: readonly Family[]): Pin {
  parseHarnessRef(printHarnessRef({ name, version }));

  return { plugin: harnessNamed(name), version, families };
}

// Every string the families carry, release first, then nightly, family by family in the file's order.
function modelsOf(families: readonly Family[]): string[] {
  return families.flatMap((family) => [family.release, ...family.nightly]);
}

/** Every model string a pin lists, release first, then nightly, family by family in the file's order: what a page lists and the nightly builds. */
export function pinnedModels(pin: Pin): string[] {
  return modelsOf(pin.families);
}

/** Each family's release string, in the file's order: what the release tier builds beyond the probe name. */
export function releaseModels(pin: Pin): string[] {
  return pin.families.map((family) => family.release);
}

/**
 * The pin of the harness `name` among `pins`, held to a run `model` names: the probe name, which every pin carries,
 * or a string the pin lists. The tier's subject and the release gate's cache key read a run by this one rule; `file`
 * names the pins file in a refusal.
 *
 * @throws {Error} the file pins no harness `name`, or its pin lists no such string
 */
export function pinForRun(pins: readonly Pin[], name: string, model: string, file: string): Pin {
  const pin = pins.find((entry) => entry.plugin.name === name);
  if (pin === undefined) throw new Error(`${file} does not pin ${name}`);
  if (model !== PROBE_MODEL && !pinnedModels(pin).includes(model)) {
    throw new Error(`${file} lists no ${JSON.stringify(model)} for ${name}`);
  }

  return pin;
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
    ([family, { release, nightly }]): Family => ({ name: family, release, nightly }),
  );
  const seen = new Set<string>();
  for (const model of modelsOf(families)) {
    if (seen.has(model)) {
      throw new Error(`the pins file lists ${JSON.stringify(model)} twice for ${name}`);
    }
    seen.add(model);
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
    pin.families.map((family) => [
      family.name,
      { release: family.release, nightly: family.nightly },
    ]),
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
