// The skill listing is computed from the placement, never cloned: the config directory's skills come first, then the
// workspace's, each named by its frontmatter or its folder; the probe's own skill leaves the cloned listing and the
// bundled entries stay. A listing cloned whole would be right only for a placement with the probe's skills.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  placementSkills,
  skillOfText,
  withSkillListing,
} from "../../../../src/harnesses/claude-code/request/skills.ts";
import { withScratch } from "../harness/fixtures.ts";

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

test("frontmatter names and describes a skill as the skills page says: yaml scalars, the body's first line when it is absent, nothing when it is malformed", () => {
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
    description: "",
    listed: true,
  });
  expect(skillOfText("---\nname: named\n---\n\nFirst body line.\n", "x")).toEqual({
    name: "named",
    description: "First body line.",
    listed: true,
  });
});

test("the placement's skills come config directory first, then workspace, in folder order", async () => {
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const workspace = join(scratch, "work");
    skill(
      join(workspace, ".claude", "skills"),
      "tally",
      "name: tally\ndescription: Counts the notes",
    );
    skill(join(workspace, ".claude", "skills"), "alpha", "name: alpha\ndescription: First by name");
    skill(join(home, "skills"), "nod", "name: nod\ndescription: Nods");
    expect(placementSkills({ home, osHome: home, workspace }).map((item) => item.name)).toEqual([
      "nod",
      "alpha",
      "tally",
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
    expect(withSkillListing(CLONED, { home, osHome: home, workspace })).toBe(
      [
        "# Environment",
        "You are powered by the model m.",
        "The following skills are available for use with the Skill tool:\n\n- tally: Counts the notes\n- dataviz: Bundled one\n- init: Bundled two",
        "Today's date is 2026-03-04.",
      ].join("\n\n"),
    );
    expect(withSkillListing("No listing here.", { home, osHome: home, workspace })).toBe(
      "No listing here.",
    );
  });
});

test("a listing left with no skill drops its section; a description over two lines stays one entry", async () => {
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const workspace = join(scratch, "work");
    const inside =
      "# Environment\n\nThe following skills are available for use with the Skill tool:\n\n- greet: Greets the probe\n\nToday's date is 2026-03-04.";
    expect(withSkillListing(inside, { home, osHome: home, workspace })).toBe(
      "# Environment\n\nToday's date is 2026-03-04.",
    );
    const atStart =
      "The following skills are available for use with the Skill tool:\n\n- greet: Greets the probe\n\nToday's date is 2026-03-04.";
    expect(withSkillListing(atStart, { home, osHome: home, workspace })).toBe(
      "Today's date is 2026-03-04.",
    );
    const atEnd =
      "# Environment\n\nThe following skills are available for use with the Skill tool:\n\n- greet: Greets the probe";
    expect(withSkillListing(atEnd, { home, osHome: home, workspace })).toBe("# Environment");

    const twoLines =
      "The following skills are available for use with the Skill tool:\n\n- greet: Greets the probe\n- long: First line\n  second line\n\nToday's date is 2026-03-04.";
    expect(withSkillListing(twoLines, { home, osHome: home, workspace })).toBe(
      "The following skills are available for use with the Skill tool:\n\n- long: First line\n  second line\n\nToday's date is 2026-03-04.",
    );
  });
});

test("a skill the model may not invoke, and folders the skills page reserves, stay out of the listing", async () => {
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
      "anthropic-skills",
      "name: reserved\ndescription: Reserved",
    );
    skill(
      join(workspace, ".claude", "skills"),
      "anthropic-skills:extra",
      "name: reserved-too\ndescription: Reserved",
    );
    expect(placementSkills({ home, osHome: home, workspace }).map((item) => item.name)).toEqual([
      "listed",
    ]);
  });
});

test("the listing cuts a long description at 1,536 characters and shows angle brackets as entities", async () => {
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
    const listing = withSkillListing(
      "The following skills are available for use with the Skill tool:\n\n- greet: Greets the probe",
      { home, osHome: home, workspace },
    );
    const lines = listing.split("\n");
    expect(lines.find((line) => line.startsWith("- long:"))?.length).toBe("- long: ".length + 1536);
    expect(lines).toContain("- angles: Use &lt;branch&gt; or &lt;tag&gt;");
  });
});

test("the page's boolean forms unlist a skill, and when_to_use joins the description without a stray space", () => {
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
  ).toBe("Does it. When asked.");
  expect(skillOfText("---\nname: s\nwhen_to_use: When asked.\n---\n", "x").description).toBe(
    "When asked.",
  );
});
