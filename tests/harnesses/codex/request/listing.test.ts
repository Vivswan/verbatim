// The skills listing against Codex's budget (`render_catalog`, `build_aliased_catalog`, `aliased_render_is_better`):
// a listing that fits whole under its roots table and costs less than by full paths passes; one Codex would spell
// by full paths, or trim, refuses by name with its costs.
import { expect, setDefaultTimeout, test } from "bun:test";
import { checkListing, type ListedSkill } from "../../../../src/harnesses/codex/request/listing.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const INTRO =
  "A skill is a set of local instructions to follow that is stored in a `SKILL.md` file. Below is the list of skills that can be used. Each entry includes a name and a short path that can be expanded into an absolute path using the skill roots table.";

const WINDOW = "two percent of the context window";

// A skill under the root at `index`, its rows under the alias and by the full path.
function skill(name: string, index: number, root: string): ListedSkill {
  return {
    aliased: `- ${name}: (file: r${index}/${name}/SKILL.md)`,
    absolute: `- ${name}: (file: ${root}/${name}/SKILL.md)`,
  };
}

test("the exemplar's listing fits the catalog window's budget; a budget of twenty tokens omits rows; many single-skill roots make the full paths cheaper", () => {
  const system = "/home/example/.codex/skills/.system";
  const project = "/home/example/project/.agents/skills";
  const roots = [`- \`r0\` = \`${system}\``, `- \`r1\` = \`${project}\``];
  const skills = [
    ...["imagegen", "openai-docs", "skill-creator", "skill-installer"].map((n) =>
      skill(n, 0, system),
    ),
    skill("greet", 1, project),
  ];
  // Two percent of 272000: five rows of eleven or twelve tokens and a table costing nothing over the longer
  // full-path intro.
  expect(() => checkListing(INTRO, roots, skills, { tokens: 5440n, source: WINDOW })).not.toThrow();
  expect(() => checkListing(INTRO, roots, [], { tokens: 1n, source: WINDOW })).not.toThrow();
  expect(() => checkListing(INTRO, roots, skills, { tokens: 20n, source: WINDOW })).toThrow(
    "the listing costs 59 tokens under its roots table and 100 by full paths against the 20 Codex gives it (two percent of the context window); Codex then omits rows, which the derivation does not render, so use --live",
  );

  // Twenty roots of one skill each: the table (184 tokens over the full-path intro) outgrows the rows' saving
  // (eight tokens a row against fifteen or sixteen), and the full paths come cheaper.
  const many = Array.from({ length: 20 }, (_, i) => `/home/example/p${i}/.agents/skills`);
  const manyRoots = many.map((root, i) => `- \`r${i}\` = \`${root}\``);
  const each = many.map((root, i) => skill(`s${i}`, i, root));
  expect(() => checkListing(INTRO, manyRoots, each, { tokens: 5440n, source: WINDOW })).toThrow(
    "the listing costs 344 tokens under its roots table and 310 by full paths against the 5440 Codex gives it (two percent of the context window); Codex then lists the skills by their full paths, a layout the derivation does not render, so use --live",
  );
  // A budget the table leaves short, with the full paths fitting, is the same layout; one neither fits trims.
  expect(() => checkListing(INTRO, manyRoots, each, { tokens: 320n, source: WINDOW })).toThrow(
    "lists the skills by their full paths",
  );
  expect(() => checkListing(INTRO, manyRoots, each, { tokens: 10n, source: WINDOW })).toThrow(
    "Codex then omits rows",
  );
});
