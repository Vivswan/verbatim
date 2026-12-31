// The agent listing is computed from the placement, never cloned: the workspace's agents, then the config
// directory's, merged with the bundled entries by name with letter case aside, each with the tools it may use. A
// listing cloned whole would be right only for a placement with no agents of its own. The rules pinned here are
// what 2.1.353 printed for a placement authored to show each one.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  agentListingOf,
  agentOfText,
  placementAgents,
} from "../../../../src/harnesses/claude-code/listings/agents.ts";
import { withScratch } from "../harness/fixtures.ts";

const CLONED = [
  "# Environment",
  "Available agent types for the Agent tool:\n- claude: Catch-all for any task. (Tools: *)\n- Explore: Read-only search agent. (Tools: All tools except Agent, Edit)\n- general-purpose: General-purpose agent. (Tools: *)",
  "The following skills are available for use with the Skill tool:\n\n- greet: Greets the probe",
].join("\n\n");

function agent(root: string, file: string, frontmatter: string): void {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, file), `---\n${frontmatter}\n---\nBody.\n`);
}

test("an agent file's frontmatter names the entry: its description as given, the allow list, else everything but the deny list, else everything", () => {
  expect(
    agentOfText("---\nname: tester\ndescription: Runs the tests\ntools: Read, Grep\n---\n", "x"),
  ).toEqual({
    name: "tester",
    line: "- tester: Runs the tests (Tools: Read, Grep)",
  });
  expect(
    agentOfText("---\nname: writer\ndescription: Writes notes\ndisallowedTools: Bash\n---\n", "x")
      .line,
  ).toBe("- writer: Writes notes (Tools: All tools except Bash)");
  expect(agentOfText("---\ndescription: Reviews changes\n---\n", "reviewer").line).toBe(
    "- reviewer: Reviews changes (Tools: All tools)",
  );
  expect(
    agentOfText(
      "---\nname: both\ndescription: Both lists\ntools: [Read]\ndisallowedTools: Bash\n---\n",
      "x",
    ).line,
  ).toBe("- both: Both lists (Tools: Read)");
  expect(
    agentOfText("---\nname: multi\ndescription: |\n  First line\n  second line\n---\n", "x").line,
  ).toBe("- multi: First line\nsecond line\n (Tools: All tools)");
});

test("the placement's agents come workspace first, then config directory, a name listed once; the listing merges them with the bundled entries by name with letter case aside", async () => {
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const workspace = join(scratch, "work");
    agent(
      join(workspace, ".claude", "agents"),
      "both.md",
      "name: both\ndescription: The workspace copy",
    );
    agent(join(home, "agents"), "both.md", "name: both\ndescription: The home copy");
    agent(
      join(home, "agents"),
      "homeagent.md",
      "name: homeagent\ndescription: Under the config directory",
    );
    agent(
      join(workspace, ".claude", "agents"),
      "notes.txt",
      "name: skipped\ndescription: Not an agent file",
    );
    const placement = { home, userHome: home, workspace, tree: workspace };

    expect(placementAgents(placement).map((entry) => entry.name)).toEqual(["both", "homeagent"]);
    expect(agentListingOf(CLONED, placement)).toEqual({
      text: [
        "# Environment",
        "Available agent types for the Agent tool:\n- both: The workspace copy (Tools: All tools)\n" +
          "- claude: Catch-all for any task. (Tools: *)\n- Explore: Read-only search agent. (Tools: All tools except Agent, Edit)\n" +
          "- general-purpose: General-purpose agent. (Tools: *)\n- homeagent: Under the config directory (Tools: All tools)",
        "The following skills are available for use with the Skill tool:\n\n- greet: Greets the probe",
      ].join("\n\n"),
      types: ["both", "claude", "Explore", "general-purpose", "homeagent"],
    });
    expect(agentListingOf("No listing here.", placement)).toEqual({
      text: "No listing here.",
      types: [],
    });
  });
});

// The types come from the merged entries, never from a reparse of the rendered listing: a description holding a
// blank line would end the reparse at that line and lose every type after it (a continuing turn would then
// withdraw a type that stands).
test("an agent whose description holds a blank line keeps every type after it in the listing's types", async () => {
  await withScratch((home) => {
    agent(
      join(home, "agents"),
      "alpha.md",
      "name: alpha\ndescription: |\n  First line.\n\n  Second line.",
    );
    const placement = { home, userHome: home, workspace: home, tree: home };

    const listing = agentListingOf(CLONED, placement);
    expect(listing.types).toEqual(["alpha", "claude", "Explore", "general-purpose"]);
    expect(listing.text).toContain("- alpha: First line.\n\nSecond line.\n (Tools: All tools)");
  });
});

// A regular file where an agents folder would be is no folder: the reader lists nothing there, as for a missing
// folder, instead of throwing ENOTDIR when a continuing turn reads the types for its withdrawals.
test("a regular file at an agents folder's path lists no agents", async () => {
  await withScratch((home) => {
    const workspace = join(home, "work");
    mkdirSync(join(workspace, ".claude"), { recursive: true });
    writeFileSync(join(workspace, ".claude", "agents"), "not a folder\n");
    writeFileSync(join(home, "agents"), "not a folder\n");

    expect(placementAgents({ home, userHome: home, workspace, tree: workspace })).toEqual([]);
  });
});
