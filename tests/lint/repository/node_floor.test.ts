// The Node floor is declared once, as engines.node, and read by @types/node and by every setup-node pin in the
// repository's own workflows and composite actions. A higher @types/node major typechecks until code reaches an
// API the floor lacks (a bump to 25 passed CI), so only this test holds the readers to the floor's major.
import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { mapValues } from "es-toolkit";
import { coerce, minVersion } from "semver";
import { parse as parseYaml } from "yaml";
import manifest from "../../../package.json" with { type: "json" };
import { STORE_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const GITHUB = new URL("../../../.github/", import.meta.url);
const SETUP_NODE = "actions/setup-node@";
// A file with this header arrives by the platform's sync, so its pins are the platform's, not the floor's readers.
const MANAGED = "managed by Vivswan/repo-platform";

interface Step {
  readonly uses?: string;
  readonly with?: Readonly<Record<string, unknown>>;
}

interface StepGroup {
  readonly steps?: readonly Step[];
}

interface Document {
  readonly jobs?: Readonly<Record<string, StepGroup>>;
  readonly runs?: StepGroup;
}

/** The repo-owned workflows and composite actions under .github, each as its path from there and its text. */
function ownedSources(): readonly { readonly file: string; readonly text: string }[] {
  const workflows = readdirSync(new URL("workflows/", GITHUB)).map((name) => `workflows/${name}`);
  const actions = readdirSync(new URL("actions/", GITHUB)).map(
    (name) => `actions/${name}/action.yml`,
  );

  return [...workflows, ...actions]
    .map((file) => ({ file, text: readFileSync(new URL(file, GITHUB), "utf8") }))
    .filter(({ text }) => !text.includes(MANAGED));
}

/**
 * The major each setup-node step pins, keyed by its file, in a workflow its job, and the step's place in the job,
 * since a job may pin one leg apart (executables.yml's macOS x64 leg); no entry without a step.
 */
function ciNodeMajors(): Readonly<Record<string, number | undefined>> {
  const groups = ownedSources().flatMap(({ file, text }) => {
    const document: Document = parseYaml(text);
    const jobs = Object.entries(document.jobs ?? {}).map(
      ([job, group]) => [`${file} ${job}`, group] as const,
    );

    return document.runs === undefined ? jobs : [...jobs, [file, document.runs] as const];
  });

  return Object.fromEntries(
    groups.flatMap(([name, { steps }]) =>
      (steps ?? []).flatMap((step, index) => {
        if (!step.uses?.startsWith(SETUP_NODE)) return [];

        return [[`${name} step ${index + 1}`, coerce(String(step.with?.["node-version"]))?.major]];
      }),
    ),
  );
}

test("the @types/node major and every repo-owned setup-node pin equal the engines.node floor's major", () => {
  const floor = minVersion(manifest.engines.node)?.major;
  const ciMajors = ciNodeMajors();
  const readers = {
    "@types/node": coerce(manifest.devDependencies["@types/node"])?.major,
    ...ciMajors,
  };

  expect(floor).toBeNumber();
  expect(Object.keys(ciMajors)).not.toHaveLength(0);
  expect(readers).toEqual(mapValues(readers, () => floor));
});
