// The skill listing is computed from the placement, never cloned: the config directory's skills come first, then the
// workspace's, each named by its folder with its accepted frontmatter name after it; the probe's own skill leaves
// the cloned listing and the bundled entries stay. A listing cloned whole would be right only for a placement with
// the probe's skills. The rules pinned here are what 2.1.353 and 2.1.358 printed for placements authored to show
// each one.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  placementSkills,
  skillOfText,
  withSkillListing,
} from "../../../../src/harnesses/claude-code/listings/skills.ts";
import { viewOf } from "../../../../src/harnesses/contract/placement/view.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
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
    const placement = placedAt(home, workspace);

    expect(placementSkills(viewOf(placement), placement)).toEqual([]);
    expect(withSkillListing(CLONED, viewOf(placement), placement)).toBe(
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
    folder: "x",
    name: "tally",
    description: "Counts: every line, twice",
    listed: true,
  });
  expect(skillOfText("---\ndescription: >-\n  Folded\n  over two lines\n---\n", "zeta")).toEqual({
    folder: "zeta",
    name: undefined,
    description: "Folded over two lines",
    listed: true,
  });
  expect(skillOfText("\nSummarize the project.\nThen stop.\n", "plain")).toEqual({
    folder: "plain",
    name: undefined,
    description: "Summarize the project.",
    listed: true,
  });
  expect(skillOfText("---\ndescription: [unterminated\n---\n\nBody line.\n", "broken")).toEqual({
    folder: "broken",
    name: undefined,
    description: "[unterminated",
    listed: true,
  });
  expect(skillOfText("---\nname: : :\n: [\n---\n\nBody line.\n", "twice")).toEqual({
    folder: "twice",
    name: undefined,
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
    folder: "x",
    name: "named",
    description: "First body line.",
    listed: true,
  });
});

test("the placement's skills come config directory first, then workspace, each by folder with letter case aside, a folder listed once", async () => {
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
    expect(placementSkills(viewOf(placedAt(home, workspace)), placedAt(home, workspace))).toEqual([
      { folder: "nod", name: "nod", description: "Nods", listed: true },
      { folder: "alpha", name: "alpha", description: "First by name", listed: true },
      { folder: "Beta", name: "Beta", description: "Second by name", listed: true },
      { folder: "tally", name: "tally", description: "Counts the notes", listed: true },
    ]);
  });
});

// The skills page: project skills load from `.claude/skills/` in the cwd and every parent up to the repository
// root, the root's first; a folder two roots reach through a link loads once; a name two roots hold lists a
// directory-qualified entry no capture measured, so it refuses (GAPS `skills`).
test("project skills come from every .claude/skills from the repository root down to the workspace, a linked folder once; a name two roots hold refuses", async () => {
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const repo = join(scratch, "repo");
    const workspace = join(repo, "packages", "web");
    mkdirSync(join(repo, ".git"), { recursive: true });
    skill(
      join(scratch, ".claude", "skills"),
      "outside",
      "name: outside\ndescription: Above the root",
    );
    skill(join(repo, ".claude", "skills"), "deploy", "name: deploy\ndescription: The root deploy");
    skill(join(repo, "packages", ".claude", "skills"), "mid", "name: mid\ndescription: Between");
    skill(
      join(workspace, ".claude", "skills"),
      "near",
      "name: near\ndescription: The workspace near",
    );
    symlinkSync(
      join(repo, ".claude", "skills", "deploy"),
      join(workspace, ".claude", "skills", "deploy-link"),
    );
    const placement = placedAt(home, workspace);

    expect(placementSkills(viewOf(placement), placement)).toEqual([
      { folder: "deploy", name: "deploy", description: "The root deploy", listed: true },
      { folder: "mid", name: "mid", description: "Between", listed: true },
      { folder: "near", name: "near", description: "The workspace near", listed: true },
    ]);

    skill(
      join(workspace, ".claude", "skills"),
      "deploy",
      "name: deploy\ndescription: The near deploy",
    );
    expect(() => placementSkills(viewOf(placement), placement)).toThrow(
      "holds a skill folder named deploy",
    );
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
    expect(
      withSkillListing(CLONED, viewOf(placedAt(home, workspace)), placedAt(home, workspace)),
    ).toBe(
      [
        "# Environment",
        "You are powered by the model m.",
        "The following skills are available for use with the Skill tool:\n\n- tally: Counts the notes\n- dataviz: Bundled one\n- init: Bundled two",
        "Today's date is 2026-03-04.",
      ].join("\n\n"),
    );
    expect(
      withSkillListing(
        "No listing here.",
        viewOf(placedAt(home, workspace)),
        placedAt(home, workspace),
      ),
    ).toBe("No listing here.");
  });
});

test("a listing left with no skill drops its section; a description over two lines stays one entry", async () => {
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const workspace = join(scratch, "work");
    const inside =
      "# Environment\n\nThe following skills are available for use with the Skill tool:\n\n- greet: Greets the probe\n\nToday's date is 2026-03-04.";
    expect(
      withSkillListing(inside, viewOf(placedAt(home, workspace)), placedAt(home, workspace)),
    ).toBe("# Environment\n\nToday's date is 2026-03-04.");
    const atStart =
      "The following skills are available for use with the Skill tool:\n\n- greet: Greets the probe\n\nToday's date is 2026-03-04.";
    expect(
      withSkillListing(atStart, viewOf(placedAt(home, workspace)), placedAt(home, workspace)),
    ).toBe("Today's date is 2026-03-04.");
    const atEnd =
      "# Environment\n\nThe following skills are available for use with the Skill tool:\n\n- greet: Greets the probe";
    expect(
      withSkillListing(atEnd, viewOf(placedAt(home, workspace)), placedAt(home, workspace)),
    ).toBe("# Environment");

    const twoLines =
      "The following skills are available for use with the Skill tool:\n\n- greet: Greets the probe\n- long: First line\n  second line\n\nToday's date is 2026-03-04.";
    expect(
      withSkillListing(twoLines, viewOf(placedAt(home, workspace)), placedAt(home, workspace)),
    ).toBe(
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
      placementSkills(viewOf(placedAt(home, workspace)), placedAt(home, workspace)).map(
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
      'name: angles\ndescription: Use <branch> or <tag> & "quotes"',
    );
    skill(
      join(workspace, ".claude", "skills"),
      "split",
      `name: split\ndescription: ${"x".repeat(1528)}<b>and more</b>`,
    );
    const listing = withSkillListing(
      "The following skills are available for use with the Skill tool:\n\n- greet: Greets the probe",
      viewOf(placedAt(home, workspace)),
      placedAt(home, workspace),
    );
    const lines = listing.split("\n");
    const long = lines.find((line) => line.startsWith("- long:")) ?? "";
    expect(long.length).toBe("- long: ".length + 1536);
    expect(long.endsWith("x\u2026")).toBe(true);
    expect(lines).toContain('- angles: Use &lt;branch&gt; or &lt;tag&gt; & "quotes"');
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

// The listing names a skill by its folder, measured at 2.1.358 on placements authored for it (GAPS `skills`): the
// frontmatter name follows in parentheses where it differs from the folder and is made of letters, digits, dashes,
// underscores, dots and colons (a space, a tab, or a punctuation mark outside those dropped it), and is shown once,
// the first folder claiming it; a folder once under its first root, the config directory's first; each root's
// folders sorted with letter case aside.
test("the listing names a skill by its folder, the frontmatter name in parentheses where it differs, is accepted and is not yet claimed", async () => {
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const workspace = join(scratch, "work");
    const own = join(workspace, ".claude", "skills");
    skill(join(home, "skills"), "shared", "name: from-config\ndescription: Config folder shared");
    skill(own, "shared", "name: from-workspace\ndescription: Workspace folder shared");
    skill(own, "one", "name: same\ndescription: Folder one named same");
    skill(own, "two", "name: same\ndescription: Folder two named same");
    skill(own, "exact", "name: exact\ndescription: Folder and name equal");
    skill(own, "Mixed", "name: mixed\ndescription: Folder with a capital");
    skill(own, "zzz", "description: No name at all");
    skill(own, "c1", "name: x!y\ndescription: Refused by its mark");
    skill(own, "c2", "name: x y\ndescription: Refused by its space");
    skill(own, "c3", "name: x.y_z:w-V9\ndescription: Kept whole");
    skill(own, "c4", "name: cr\u00e8me\ndescription: Kept with its letter");
    skill(own, "second", "name: exact\ndescription: Named like the exact folder");
    skill(own, "claimer", "name: from-config\ndescription: Named like the config folder's name");
    // Folders the harness refuses as skills, and names at the cap: measured at 2.1.358, a bracket, a tab or two
    // spaces in the folder refused it, a name of 257 characters dropped the name and one of 256 stood.
    skill(own, "a<bad>", "name: same\ndescription: Refused by its bracket");
    skill(own, "tab\tname", "name: tabbed\ndescription: Refused by its tab");
    skill(own, "two  spaces", "name: spaced\ndescription: Refused by its spaces");
    skill(own, "long", `name: ${"a".repeat(257)}\ndescription: A name past the cap`);
    skill(own, "edge", `name: ${"b".repeat(256)}\ndescription: A name at the cap`);
    // A reserved frontmatter name keeps the skill out, as the errors page says; a no-break space refuses the folder,
    // where one inner space stands.
    skill(own, "demo", "name: anthropic-skills:demo\ndescription: Refused by its reserved name");
    skill(own, "bare", "name: anthropic-skills\ndescription: Refused by the bare reserved name");
    skill(own, "a\u00a0bad", "name: fine\ndescription: Refused by its no-break space");
    skill(own, "one space", "name: spaced-out\ndescription: One inner space stands");
    // A folder named as a bundled skill takes the bundled entry's place, and a bundled name is claimed before the
    // placement's (a fenced check at 2.1.358).
    skill(own, "init", "name: custom-init\ndescription: Under the bundled folder name");
    skill(own, "other", "name: dataviz\ndescription: Named like a bundled skill");
    // A second folder that is a link to the first lists nothing: the harness lists a directory once by its real
    // path (a fenced check at 2.1.358, exact).
    symlinkSync("exact", join(own, "linked"));

    expect(
      withSkillListing(CLONED, viewOf(placedAt(home, workspace)), placedAt(home, workspace)),
    ).toBe(
      [
        "# Environment",
        "You are powered by the model m.",
        [
          "The following skills are available for use with the Skill tool:",
          "",
          "- shared (from-config): Config folder shared",
          "- c1: Refused by its mark",
          "- c2: Refused by its space",
          "- c3 (x.y_z:w-V9): Kept whole",
          "- c4 (cr\u00e8me): Kept with its letter",
          "- claimer: Named like the config folder's name",
          `- edge (${"b".repeat(256)}): A name at the cap`,
          "- exact: Folder and name equal",
          "- init (custom-init): Under the bundled folder name",
          "- long: A name past the cap",
          "- Mixed (mixed): Folder with a capital",
          "- one (same): Folder one named same",
          "- one space (spaced-out): One inner space stands",
          "- other: Named like a bundled skill",
          "- second: Named like the exact folder",
          "- two: Folder two named same",
          "- zzz: No name at all",
          "- dataviz: Bundled one",
        ].join("\n"),
        "Today's date is 2026-03-04.",
      ].join("\n\n"),
    );
  });
});
