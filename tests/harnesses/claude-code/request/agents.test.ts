// The agent listing is computed from the placement, never cloned: the workspace's agents, then the config
// directory's, merged with the bundled entries by name with letter case aside, each with the tools it may use. A
// listing cloned whole would be right only for a placement with no agents of its own. The rules pinned here are
// what 2.1.353 printed for a placement authored to show each one.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  agentOfText,
  placementAgents,
  withAgentListing,
} from "../../../../src/harnesses/claude-code/request/agents.ts";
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
    const placement = { home, osHome: home, workspace, tree: workspace };

    expect(placementAgents(placement).map((entry) => entry.name)).toEqual(["both", "homeagent"]);
    expect(withAgentListing(CLONED, placement)).toBe(
      [
        "# Environment",
        "Available agent types for the Agent tool:\n- both: The workspace copy (Tools: All tools)\n" +
          "- claude: Catch-all for any task. (Tools: *)\n- Explore: Read-only search agent. (Tools: All tools except Agent, Edit)\n" +
          "- general-purpose: General-purpose agent. (Tools: *)\n- homeagent: Under the config directory (Tools: All tools)",
        "The following skills are available for use with the Skill tool:\n\n- greet: Greets the probe",
      ].join("\n\n"),
    );
    expect(withAgentListing("No listing here.", placement)).toBe("No listing here.");
  });
});
