// The skill listing is computed from the placement, never cloned: the config directory's skills come first, then the
// workspace's, each named by its frontmatter or its folder; the probe's own skill leaves the cloned listing and the
// bundled entries stay. A listing cloned whole would be right only for a placement with the probe's skills. The
// rules pinned here are what 2.1.353 printed for a placement authored to show each one.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  placementSkills,
  skillOfText,
  withSkillListing,
} from "../../../../src/harnesses/claude-code/listings/skills.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { withScratch } from "../harness/fixtures.ts";

setDefaultTimeout(STORE_CAP);

const CLONED = [
  "# Environment",
  "You are powered by the model m.",
  "The following skills are available for use with the Skill tool:\n\n- greet: Greets the probe\n- dataviz: Bundled one\n- init: Bundled two",
  "Today's date is 2026-03-04.",
].join("\n\n");

function skill(root: string, folder: string, frontmatter: string): void {
  mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, folder, "SKILL.md"), `---\n${frontmatter}\n---\n\nBody.\n`);
}

// A regular file where a skills folder would be is no folder: the reader lists nothing there, as for a missing
// folder, instead of throwing ENOTDIR when a turn sends the listing.
test("a regular file at a skills folder's path lists no skills, and the bundled entries stand", async () => {
  await withScratch((home) => {
    const workspace = join(home, "work");
    mkdirSync(join(workspace, ".claude"), { recursive: true });
    writeFileSync(join(workspace, ".claude", "skills"), "not a folder\n");
    writeFileSync(join(home, "skills"), "not a folder\n");
    const placement = { home, userHome: home, workspace, tree: workspace };

    expect(placementSkills(placement)).toEqual([]);
    expect(withSkillListing(CLONED, placement)).toBe(
      [
        "# Environment",
        "You are powered by the model m.",
        "The following skills are available for use with the Skill tool:\n\n- dataviz: Bundled one\n- init: Bundled two",
        "Today's date is 2026-03-04.",
      ].join("\n\n"),
    );
  });
});

test("frontmatter names and describes a skill as the binary reads it: yaml scalars, the body's first line when it is absent, a refused value read again quoted", () => {
  expect(
    skillOfText('---\nname: tally\ndescription: "Counts: every line, twice"\n---\n\nCount.\n', "x"),
  ).toEqual({
    name: "tally",
    description: "Counts: every line, twice",
    listed: true,
  });
  expect(skillOfText("---\ndescription: >-\n  Folded\n  over two lines\n---\n", "zeta")).toEqual({
    name: "zeta",
    description: "Folded over two lines",
    listed: true,
  });
  expect(skillOfText("\nSummarize the project.\nThen stop.\n", "plain")).toEqual({
    name: "plain",
    description: "Summarize the project.",
    listed: true,
  });
  expect(skillOfText("---\ndescription: [unterminated\n---\n\nBody line.\n", "broken")).toEqual({
    name: "broken",
    description: "[unterminated",
    listed: true,
  });
  expect(skillOfText("---\nname: : :\n: [\n---\n\nBody line.\n", "twice")).toEqual({
    name: "twice",
    description: "",
    listed: true,
  });
  expect(
    skillOfText("---\nname: block\ndescription: |\n  First line\n  second line\n---\n", "x")
      .description,
  ).toBe("First line second line");
  const heading = `# ${"word ".repeat(30).trim()}`;
  expect(skillOfText(`---\nname: h\n---\n\n${heading}\n`, "x").description).toBe(
    `${heading.slice(2, 99)}...`,
  );
  expect(skillOfText("---\nname: named\n---\n\nFirst body line.\n", "x")).toEqual({
    name: "named",
    description: "First body line.",
    listed: true,
  });
});

test("the placement's skills come config directory first, then workspace, each by name with letter case aside, a name listed once", async () => {
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const workspace = join(scratch, "work");
    skill(
      join(workspace, ".claude", "skills"),
      "tally",
      "name: tally\ndescription: Counts the notes",
    );
    skill(join(workspace, ".claude", "skills"), "alpha", "name: alpha\ndescription: First by name");
    skill(join(workspace, ".claude", "skills"), "Beta", "name: Beta\ndescription: Second by name");
    skill(join(workspace, ".claude", "skills"), "nod", "name: nod\ndescription: The workspace nod");
    skill(join(home, "skills"), "nod", "name: nod\ndescription: Nods");
    expect(placementSkills({ home, userHome: home, workspace, tree: workspace })).toEqual([
      { name: "nod", description: "Nods", listed: true },
      { name: "alpha", description: "First by name", listed: true },
      { name: "Beta", description: "Second by name", listed: true },
      { name: "tally", description: "Counts the notes", listed: true },
    ]);
  });
});

test("the cloned listing keeps the bundled entries, drops the probe's skill, and lists the placement's first", async () => {
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const workspace = join(scratch, "work");
    skill(
      join(workspace, ".claude", "skills"),
      "tally",
      "name: tally\ndescription: Counts the notes",
    );
    expect(withSkillListing(CLONED, { home, userHome: home, workspace, tree: workspace })).toBe(
      [
        "# Environment",
        "You are powered by the model m.",
        "The following skills are available for use with the Skill tool:\n\n- tally: Counts the notes\n- dataviz: Bundled one\n- init: Bundled two",
        "Today's date is 2026-03-04.",
      ].join("\n\n"),
    );
    expect(
      withSkillListing("No listing here.", { home, userHome: home, workspace, tree: workspace }),
    ).toBe("No listing here.");
  });
});

test("a listing left with no skill drops its section; a description over two lines stays one entry", async () => {
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const workspace = join(scratch, "work");
    const inside =
      "# Environment\n\nThe following skills are available for use with the Skill tool:\n\n- greet: Greets the probe\n\nToday's date is 2026-03-04.";
    expect(withSkillListing(inside, { home, userHome: home, workspace, tree: workspace })).toBe(
      "# Environment\n\nToday's date is 2026-03-04.",
    );
    const atStart =
      "The following skills are available for use with the Skill tool:\n\n- greet: Greets the probe\n\nToday's date is 2026-03-04.";
    expect(withSkillListing(atStart, { home, userHome: home, workspace, tree: workspace })).toBe(
      "Today's date is 2026-03-04.",
    );
    const atEnd =
      "# Environment\n\nThe following skills are available for use with the Skill tool:\n\n- greet: Greets the probe";
    expect(withSkillListing(atEnd, { home, userHome: home, workspace, tree: workspace })).toBe(
      "# Environment",
    );

    const twoLines =
      "The following skills are available for use with the Skill tool:\n\n- greet: Greets the probe\n- long: First line\n  second line\n\nToday's date is 2026-03-04.";
    expect(withSkillListing(twoLines, { home, userHome: home, workspace, tree: workspace })).toBe(
      "The following skills are available for use with the Skill tool:\n\n- long: First line\n  second line\n\nToday's date is 2026-03-04.",
    );
  });
});

test("a skill the model may not invoke, one with a paths glob, and folders the skills page reserves, stay out of the listing", async () => {
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const workspace = join(scratch, "work");
    skill(join(workspace, ".claude", "skills"), "listed", "name: listed\ndescription: Listed");
    skill(
      join(workspace, ".claude", "skills"),
      "manual",
      "name: manual\ndescription: Manual\ndisable-model-invocation: true",
    );
    skill(join(workspace, ".claude", "skills"), "Synced", "name: synced-one\ndescription: Synced");
    skill(
      join(workspace, ".claude", "skills"),
      "scoped",
      'name: scoped\ndescription: Scoped\npaths: ["src/**/*.ts"]',
    );
    skill(
      join(workspace, ".claude", "skills"),
      "scoped-string",
      "name: scoped-string\ndescription: Scoped\npaths: docs/**, README.md",
    );
    skill(
      join(workspace, ".claude", "skills"),
      "everywhere",
      'name: everywhere\ndescription: Everywhere\npaths: ["**", "*/**"]',
    );
    skill(
      join(workspace, ".claude", "skills"),
      "anthropic-skills",
      "name: reserved\ndescription: Reserved",
    );
    skill(
      join(workspace, ".claude", "skills"),
      "anthropic-skills:extra",
      "name: reserved-too\ndescription: Reserved",
    );
    expect(
      placementSkills({ home, userHome: home, workspace, tree: workspace }).map(
        (item) => item.name,
      ),
    ).toEqual(["everywhere", "listed"]);
  });
});

test("the listing shows angle brackets as entities, then cuts the text at 1,536 characters with an ellipsis last", async () => {
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const workspace = join(scratch, "work");
    skill(
      join(workspace, ".claude", "skills"),
      "long",
      `name: long\ndescription: ${"x".repeat(1537)}`,
    );
    skill(
      join(workspace, ".claude", "skills"),
      "angles",
      "name: angles\ndescription: Use <branch> or <tag>",
    );
    skill(
      join(workspace, ".claude", "skills"),
      "split",
      `name: split\ndescription: ${"x".repeat(1528)}<b>and more</b>`,
    );
    const listing = withSkillListing(
      "The following skills are available for use with the Skill tool:\n\n- greet: Greets the probe",
      { home, userHome: home, workspace, tree: workspace },
    );
    const lines = listing.split("\n");
    const long = lines.find((line) => line.startsWith("- long:")) ?? "";
    expect(long.length).toBe("- long: ".length + 1536);
    expect(long.endsWith("x\u2026")).toBe(true);
    expect(lines).toContain("- angles: Use &lt;branch&gt; or &lt;tag&gt;");
    expect(lines).toContain(`- split: ${"x".repeat(1528)}&lt;b&g\u2026`);
  });
});

test("the page's boolean forms unlist a skill, and when_to_use joins the description after a dash", () => {
  for (const form of ["true", "yes", "On", "1", "YES"]) {
    expect(
      skillOfText(`---\nname: s\ndescription: d\ndisable-model-invocation: ${form}\n---\n`, "x")
        .listed,
    ).toBe(false);
  }
  for (const form of ["false", "no", "off", "0", "maybe"]) {
    expect(
      skillOfText(`---\nname: s\ndescription: d\ndisable-model-invocation: ${form}\n---\n`, "x")
        .listed,
    ).toBe(true);
  }
  expect(
    skillOfText("---\nname: s\ndescription: Does it.\nwhen_to_use: When asked.\n---\n", "x")
      .description,
  ).toBe("Does it. - When asked.");
  expect(skillOfText("---\nname: s\nwhen_to_use: When asked.\n---\n", "x").description).toBe(
    "When asked.",
  );
});
