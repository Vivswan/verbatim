// The agent listing is computed from the placement, never cloned: the workspace's agents, then the config
// directory's, merged with the bundled entries by name with letter case aside, each with the tools it may use. A
// listing cloned whole would be right only for a placement with no agents of its own. The rules pinned here are
// what 2.1.353 printed for a placement authored to show each one.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  agentListingOf,
  agentOfText,
  placementAgents,
} from "../../../../src/harnesses/claude-code/listings/agents.ts";
import { viewOf } from "../../../../src/harnesses/contract/placement/view.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { withScratch } from "../harness/fixtures.ts";

setDefaultTimeout(STORE_CAP);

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
    // Both roots are read at any depth (the sub-agents page, "choose the subagent scope"; measured on 2.1.358).
    agent(
      join(workspace, ".claude", "agents", "review"),
      "nested.md",
      "name: nested\ndescription: Under a subfolder of the workspace's agents",
    );
    // A link to an agent file elsewhere lists as the file it reaches.
    agent(
      join(scratch, "elsewhere"),
      "linked.md",
      "name: linked\ndescription: Reached through a link",
    );
    symlinkSync(join(scratch, "elsewhere", "linked.md"), join(home, "agents", "linked.md"));
    const placement = placedAt(home, workspace);

    expect(placementAgents(viewOf(placement), placement).map((entry) => entry.name)).toEqual([
      "both",
      "nested",
      "homeagent",
      "linked",
    ]);
    expect(agentListingOf(CLONED, viewOf(placement), placement)).toEqual({
      text: [
        "# Environment",
        "Available agent types for the Agent tool:\n- both: The workspace copy (Tools: All tools)\n" +
          "- claude: Catch-all for any task. (Tools: *)\n- Explore: Read-only search agent. (Tools: All tools except Agent, Edit)\n" +
          "- general-purpose: General-purpose agent. (Tools: *)\n- homeagent: Under the config directory (Tools: All tools)\n" +
          "- linked: Reached through a link (Tools: All tools)\n" +
          "- nested: Under a subfolder of the workspace's agents (Tools: All tools)",
        "The following skills are available for use with the Skill tool:\n\n- greet: Greets the probe",
      ].join("\n\n"),
      types: ["both", "claude", "Explore", "general-purpose", "homeagent", "linked", "nested"],
    });
    expect(agentListingOf("No listing here.", viewOf(placement), placement)).toEqual({
      text: "No listing here.",
      types: [],
    });
  });
});

// Which of two definitions of one name under one root the harness keeps, measured on 2.1.358 against the recorder
// with these five pairs: the later one in path order, whatever its depth; across roots the first root still wins.
test("a name defined twice under one root keeps its last definition in path order, at any depth; across roots the first root wins", async () => {
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const workspace = join(scratch, "work");
    const root = join(workspace, ".claude", "agents");
    const pairs: [name: string, files: [path: string, description: string][]][] = [
      [
        "z",
        [
          ["z.md", "outer-z"],
          ["sub/z.md", "inner-z"],
        ],
      ],
      [
        "a",
        [
          ["a.md", "outer-a"],
          ["sub/a.md", "inner-a"],
        ],
      ],
      [
        "m",
        [
          ["m.md", "outer-m"],
          ["aaa/m.md", "inner-m"],
        ],
      ],
      [
        "n",
        [
          ["n.md", "outer-n"],
          ["zzz/n.md", "inner-n"],
        ],
      ],
      [
        "p",
        [
          ["sub/p.md", "shallow-p"],
          ["sub/deep/p.md", "deep-p"],
        ],
      ],
    ];
    for (const [name, files] of pairs) {
      for (const [path, description] of files) {
        agent(
          join(root, dirname(path)),
          basename(path),
          `name: ${name}\ndescription: ${description}`,
        );
      }
    }
    agent(join(home, "agents"), "z.md", "name: z\ndescription: home-z");
    const placement = placedAt(home, workspace);

    expect(
      Object.fromEntries(
        placementAgents(viewOf(placement), placement).map((entry) => [entry.name, entry.line]),
      ),
    ).toEqual({
      z: "- z: outer-z (Tools: All tools)",
      a: "- a: inner-a (Tools: All tools)",
      m: "- m: outer-m (Tools: All tools)",
      n: "- n: inner-n (Tools: All tools)",
      p: "- p: shallow-p (Tools: All tools)",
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
    const placement = placedAt(home, home);

    const listing = agentListingOf(CLONED, viewOf(placement), placement);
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

    expect(placementAgents(viewOf(placedAt(home, workspace)), placedAt(home, workspace))).toEqual(
      [],
    );
  });
});
