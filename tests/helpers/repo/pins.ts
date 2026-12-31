// The pins file at the boundary: an object of harness name to pin, a pin the version the tiers run the harness at
// and the model strings the release tier builds and judges beyond the probe name, which every pin carries and
// none lists. The schema holds the shape, the probe name's exclusion included (its one error, "must NOT be valid",
// is spelled out as the rule); each name and version is then a reference in the CLI grammar that names a plug-in.
// Anything else is refused at its path before a binary is fetched or a pin moved: both tiers and
// scripts/bump_pins.ts read the file through here, and a message names the file as its caller does.
import Ajv2020 from "ajv/dist/2020.js";
import {
  type Harness,
  parseHarnessRef,
  printHarnessRef,
} from "../../../src/harnesses/contract/records.ts";
import { harnessNamed } from "../../../src/harnesses/contract/registry.ts";
import { PROBE_MODEL } from "../../../src/profile/store/records.ts";

/** One pin: the plug-in, the version the tiers run it at, and the model strings the release tier builds and judges beyond the probe name, in the file's order. */
export interface Pin {
  readonly plugin: Harness;
  readonly version: string;
  readonly models: readonly string[];
}

/** What a page names as a pinned harness's model strings beyond the probe name: the strings, or why none could be read. */
export type ModelsReading =
  | { readonly models: readonly string[]; readonly failure?: never }
  | { readonly models?: never; readonly failure: string };

/** The file's shape: harness name to version and models, each model a string with text, none twice, none the probe name. */
interface PinsFile {
  readonly [name: string]: { readonly version: string; readonly models: readonly string[] };
}

const SCHEMA = {
  type: "object",
  additionalProperties: {
    type: "object",
    required: ["version", "models"],
    additionalProperties: false,
    properties: {
      version: { type: "string" },
      models: {
        type: "array",
        items: { type: "string", minLength: 1, not: { const: PROBE_MODEL } },
        uniqueItems: true,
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
export function pinOf(name: string, version: string, models: readonly string[]): Pin {
  parseHarnessRef(printHarnessRef({ name, version }));

  return { plugin: harnessNamed(name), version, models };
}

// The first schema error as the file's reader reads it: the probe name's exclusion by the rule, every other at its path.
function offSchema(): string {
  const [first] = validateShape.errors ?? [];
  const path = first?.instancePath ?? "";
  if (first?.keyword === PROBE_KEYWORD) {
    const [, name = ""] = path.split("/");

    return `the pins file lists the probe name ${PROBE_MODEL} for ${name}, which every pin carries`;
  }

  const where = path === "" ? "" : ` at ${path}`;

  return `the pins file is not an object of harness name to pin${where}: ${first?.message ?? "schema"}`;
}

/**
 * The pins a file's text names, in its order.
 *
 * @throws {Error} the text is off the schema, named at its path, or `pinOf` refuses a pin
 */
export function pinsOf(text: string): Pin[] {
  const parsed: unknown = JSON.parse(text);
  if (!validateShape(parsed)) throw new Error(offSchema());

  return Object.entries(parsed).map(([name, pin]) => pinOf(name, pin.version, pin.models));
}

/** The pins as the file spells them, one line per harness: biome spaces each line and breaks one past its width, and the newline after the brace keeps the file expanded whatever its length. */
export function printPins(pins: readonly Pin[]): string {
  const lines = pins.map(
    (pin) =>
      `  ${JSON.stringify(pin.plugin.name)}: ${JSON.stringify({ version: pin.version, models: pin.models })}`,
  );

  return `{\n${lines.join(",\n")}\n}\n`;
}
