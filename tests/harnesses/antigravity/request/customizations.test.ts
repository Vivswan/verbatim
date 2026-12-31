// The rules block and the skills list are rebuilt from the placement as agy 1.6.5 builds them, measured inside the
// fence with a file at every location the docs name: a root left out, an order swapped, a trigger honored that agy
// ignores, a cut at the wrong byte, or a name collision resolved the other way would pass every other test and only
// show as a live diff.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  HOME_PATHS,
  placementSkills,
  rulesBlock,
  skillRoots,
} from "../../../../src/harnesses/antigravity/request/customizations.ts";
import type { Placement } from "../../../../src/harnesses/contract/records/records.ts";
import { repositoryDirectories } from "../../../../src/shared/fs.ts";
import { withScratch } from "../harness/shared.ts";

const PREAMBLE =
  "The following are user-defined rules that you MUST ALWAYS FOLLOW WITHOUT ANY EXCEPTION. These rules take precedence over any other instructions.\n" +
  "Review them carefully and always take them into account when you generate responses and code:\n";
const CONDITIONAL =
  "The following are conditional rules, formatted as: - [absolute path]: [description].\n" +
  "The description provides conditions under which the rule applies. If you believe a rule should apply, view the file for further instructions.\n";

function lay(root: string, files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

function skill(name: string, description?: string): string {
  const line = description === undefined ? "" : `description: ${description}\n`;

  return `---\nname: ${name}\n${line}---\n\n# ${name}\n`;
}

function block(tag: string, text: string): string {
  return `<RULE[${tag}]>\n${text}\n</RULE[${tag}]>\n`;
}

/** A repository root above the workspace, the workspace, and a home, each holding the files the probe laid. */
function probeTree(dir: string): Placement {
  const home = join(dir, "home");
  const workspace = join(dir, "repo", "workspace");
  lay(dir, {
    "repo/.git/HEAD": "ref: refs/heads/main\n",
    "repo/AGENTS.md": "rule: parent AGENTS\n",
    "repo/GEMINI.md": "rule: parent GEMINI\n",
    "repo/.agents/skills/parent-skill/SKILL.md": skill("parent-skill", "Skill parent-skill."),
    "repo/workspace/AGENTS.md": "rule: workspace AGENTS\n",
    "repo/workspace/GEMINI.md": "rule: workspace GEMINI\n",
    "repo/workspace/.agents/AGENTS.md": "rule: workspace dot-agents AGENTS\n",
    "repo/workspace/.agents/GEMINI.md": "rule: workspace dot-agents GEMINI\n",
    "repo/workspace/.agents/rules/always.md":
      "---\ntrigger: always_on\ndescription: An always rule.\n---\nrule: workspace always_on\n",
    "repo/workspace/.agents/rules/decide.md":
      "---\ntrigger: model_decision\ndescription: Use when deciding things.\n---\nrule: workspace model_decision\n",
    "repo/workspace/.agents/rules/manual.md": "---\ntrigger: manual\n---\nrule: workspace manual\n",
    "repo/workspace/.agents/rules/globby.md":
      '---\ntrigger: glob\nglobs: "*.ts"\n---\nrule: glob\n',
    "repo/workspace/.agents/rules/bare.md": "rule: workspace bare no frontmatter\n",
    "repo/workspace/.agents/rules/folder.md/inner.md": "rule: inside a folder named like a rule\n",
    "repo/workspace/.agent/rules/legacy.md":
      "---\ntrigger: always_on\n---\nrule: legacy always_on\n",
    "repo/workspace/.agents/skills/ws-skill/SKILL.md": skill("ws-skill", "Skill ws-skill."),
    "repo/workspace/.agents/skills/nodesc-skill/SKILL.md": skill("nodesc-skill"),
    "repo/workspace/.agents/skills/unnamed/SKILL.md":
      "---\ndescription: Named by its folder.\n---\n",
    "repo/workspace/.agent/skills/legacy-skill/SKILL.md": skill("legacy-skill", "Legacy folder."),
    "home/.gemini/AGENTS.md": "rule: global gemini AGENTS\n",
    "home/.gemini/GEMINI.md": "rule: global gemini GEMINI\n",
    "home/.gemini/config/AGENTS.md": "rule: global config AGENTS\n",
    "home/.gemini/config/GEMINI.md": "rule: global config GEMINI\n",
    "home/.gemini/config/rules/global.md":
      "---\ntrigger: always_on\ndescription: A global always rule.\n---\nrule: global config always_on\n",
    "home/.gemini/config/skills/personal-skill/SKILL.md": skill("personal-skill", "Personal."),
    "home/.agents/skills/crosstool-skill/SKILL.md": skill("crosstool-skill", "Cross-tool."),
    "home/.gemini/antigravity-cli/skills/cli-skill/SKILL.md": skill("cli-skill", "CLI root."),
    "home/.gemini/skills/gemini-skill/SKILL.md": skill("gemini-skill", "Gemini root."),
  });

  return { home, userHome: home, workspace, tree: workspace };
}

test("the rules block lists the home's files under one tag, each directory's files root down, the always-on folder rules (legacy first), then the model-decision ones; manual, glob and bare files and a folder named like a rule leave no trace", async () => {
  await withScratch((dir) => {
    const placement = probeTree(dir);
    const repo = join(dir, "repo");
    const workspace = placement.workspace;

    expect(rulesBlock(placement)).toBe(
      `<user_rules>\n${PREAMBLE}${[
        block("user_global", "rule: global gemini AGENTS\n"),
        block("user_global", "rule: global gemini GEMINI\n"),
        block("user_global", "rule: global config AGENTS\n"),
        block("user_global", "rule: global config GEMINI\n"),
        block(join(repo, "AGENTS.md"), "rule: parent AGENTS\n"),
        block(join(repo, "GEMINI.md"), "rule: parent GEMINI\n"),
        block(join(workspace, "AGENTS.md"), "rule: workspace AGENTS\n"),
        block(join(workspace, "GEMINI.md"), "rule: workspace GEMINI\n"),
        block(join(workspace, ".agents/AGENTS.md"), "rule: workspace dot-agents AGENTS\n"),
        block(join(workspace, ".agents/GEMINI.md"), "rule: workspace dot-agents GEMINI\n"),
        block(join(workspace, ".agent/rules/legacy.md"), "rule: legacy always_on\n"),
        block(join(workspace, ".agents/rules/always.md"), "rule: workspace always_on\n"),
        block(
          join(placement.home, ".gemini/config/rules/global.md"),
          "rule: global config always_on\n",
        ),
      ].join(
        "",
      )}${CONDITIONAL}- file://${join(workspace, ".agents/rules/decide.md")}: Use when deciding things.\n\n</user_rules>\n`,
    );
  });
});

// Measured on 1.6.5 and 1.6.6: a `.jj` directory above the workspace marks the repository root as `.git` does
// (its rule files and skills listed), and so does a `.git` file (a linked worktree's); a `.jj` file and an `.hg`
// directory do not. The scratch root is a `.git` root of its own with a rule file, so the walk never climbs past
// it whatever holds the temp directory, and a marker that did not stop the walk shows as that rule listed.
test("a .jj directory and a .git file mark the repository root, a .jj file and an .hg directory do not", async () => {
  await withScratch((dir) => {
    lay(dir, {
      ".git/HEAD": "ref: refs/heads/main\n",
      "AGENTS.md": "rule: outer root\n",
      "jj/.jj/repo/store": "",
      "jj/AGENTS.md": "rule: jj root\n",
      "jj/workspace/AGENTS.md": "rule: jj workspace\n",
      "hg/.hg/requires": "",
      "hg/AGENTS.md": "rule: hg above\n",
      "hg/workspace/AGENTS.md": "rule: hg workspace\n",
      "gitfile/.git": "gitdir: /home/user/elsewhere/.git/worktrees/example\n",
      "gitfile/AGENTS.md": "rule: gitfile root\n",
      "gitfile/workspace/AGENTS.md": "rule: gitfile workspace\n",
      "jjfile/.jj": "not a directory\n",
      "jjfile/AGENTS.md": "rule: jjfile above\n",
      "jjfile/workspace/AGENTS.md": "rule: jjfile workspace\n",
    });
    const home = join(dir, "home");
    mkdirSync(home);
    const at = (workspace: string) =>
      rulesBlock({ home, userHome: home, workspace, tree: workspace });

    expect(at(join(dir, "jj", "workspace"))).toBe(
      `<user_rules>\n${PREAMBLE}${block(join(dir, "jj", "AGENTS.md"), "rule: jj root\n")}${block(join(dir, "jj", "workspace", "AGENTS.md"), "rule: jj workspace\n")}</user_rules>\n`,
    );
    const outer = block(join(dir, "AGENTS.md"), "rule: outer root\n");
    expect(at(join(dir, "hg", "workspace"))).toBe(
      `<user_rules>\n${PREAMBLE}${outer}${block(join(dir, "hg", "AGENTS.md"), "rule: hg above\n")}${block(join(dir, "hg", "workspace", "AGENTS.md"), "rule: hg workspace\n")}</user_rules>\n`,
    );
    expect(at(join(dir, "gitfile", "workspace"))).toBe(
      `<user_rules>\n${PREAMBLE}${block(join(dir, "gitfile", "AGENTS.md"), "rule: gitfile root\n")}${block(join(dir, "gitfile", "workspace", "AGENTS.md"), "rule: gitfile workspace\n")}</user_rules>\n`,
    );
    expect(at(join(dir, "jjfile", "workspace"))).toBe(
      `<user_rules>\n${PREAMBLE}${outer}${block(join(dir, "jjfile", "AGENTS.md"), "rule: jjfile above\n")}${block(join(dir, "jjfile", "workspace", "AGENTS.md"), "rule: jjfile workspace\n")}</user_rules>\n`,
    );
  });
});

test("the directories end at the repository root: a workspace holding .git lists no parent, and one outside any repository lists itself alone", async () => {
  await withScratch((dir) => {
    lay(dir, {
      "a/AGENTS.md": "rule: above\n",
      "a/repo/.git/HEAD": "ref: refs/heads/main\n",
      "a/repo/AGENTS.md": "rule: root\n",
      "b/AGENTS.md": "rule: above no git\n",
      "b/workspace/AGENTS.md": "rule: workspace no git\n",
    });
    const home = join(dir, "home");
    mkdirSync(home);

    expect(repositoryDirectories(join(dir, "a", "repo"))).toEqual([join(dir, "a", "repo")]);
    expect(repositoryDirectories(join(dir, "b", "workspace"))).toEqual([
      join(dir, "b", "workspace"),
    ]);
    expect(
      rulesBlock({
        home,
        userHome: home,
        workspace: join(dir, "a", "repo"),
        tree: join(dir, "a", "repo"),
      }),
    ).toBe(
      `<user_rules>\n${PREAMBLE}${block(join(dir, "a", "repo", "AGENTS.md"), "rule: root\n")}</user_rules>\n`,
    );
    expect(
      rulesBlock({
        home,
        userHome: home,
        workspace: join(dir, "b", "workspace"),
        tree: join(dir, "b", "workspace"),
      }),
    ).toBe(
      `<user_rules>\n${PREAMBLE}${block(join(dir, "b", "workspace", "AGENTS.md"), "rule: workspace no git\n")}</user_rules>\n`,
    );
    expect(
      rulesBlock({ home, userHome: home, workspace: join(dir, "home"), tree: join(dir, "home") }),
    ).toBeUndefined();
  });
});

// Measured on 1.6.5 and 1.6.6 with a repository root, a directory between, and the workspace, a file at every
// location in each: a directory's AGENTS.md and GEMINI.md come before the directory above's rule folders, which
// come before its own `.agents/AGENTS.md` and `.agents/GEMINI.md`; the workspace's rule folders close the list.
test("with directories above the workspace, each directory's top files precede the parent's rule folders, which precede its own .agents files", async () => {
  await withScratch((dir) => {
    lay(dir, {
      "repo/.git/HEAD": "ref: refs/heads/main\n",
      "repo/AGENTS.md": "rule: root AGENTS\n",
      "repo/.agents/AGENTS.md": "rule: root dot-agents AGENTS\n",
      "repo/.agents/rules/p.md": "---\ntrigger: always_on\n---\nrule: root p\n",
      "repo/.agent/rules/q.md": "---\ntrigger: always_on\n---\nrule: root legacy q\n",
      "repo/.agents/rules/r.md":
        "---\ntrigger: model_decision\ndescription: Root decision.\n---\nrule: root r\n",
      "repo/mid/GEMINI.md": "rule: mid GEMINI\n",
      "repo/mid/.agents/GEMINI.md": "rule: mid dot-agents GEMINI\n",
      "repo/mid/.agents/rules/m.md": "---\ntrigger: always_on\n---\nrule: mid m\n",
      "repo/mid/workspace/AGENTS.md": "rule: workspace AGENTS\n",
      "repo/mid/workspace/.agents/GEMINI.md": "rule: workspace dot-agents GEMINI\n",
      "repo/mid/workspace/.agents/rules/w.md": "---\ntrigger: always_on\n---\nrule: workspace w\n",
      "repo/mid/workspace/.agents/rules/x.md":
        "---\ntrigger: model_decision\ndescription: Workspace decision.\n---\nrule: workspace x\n",
      "home/.gemini/config/rules/global.md": "---\ntrigger: always_on\n---\nrule: global\n",
    });
    const home = join(dir, "home");
    const repo = join(dir, "repo");
    const mid = join(repo, "mid");
    const workspace = join(mid, "workspace");

    expect(rulesBlock({ home, userHome: home, workspace, tree: workspace })).toBe(
      `<user_rules>\n${PREAMBLE}${[
        block(join(repo, "AGENTS.md"), "rule: root AGENTS\n"),
        block(join(repo, ".agents/AGENTS.md"), "rule: root dot-agents AGENTS\n"),
        block(join(mid, "GEMINI.md"), "rule: mid GEMINI\n"),
        block(join(repo, ".agent/rules/q.md"), "rule: root legacy q\n"),
        block(join(repo, ".agents/rules/p.md"), "rule: root p\n"),
        block(join(mid, ".agents/GEMINI.md"), "rule: mid dot-agents GEMINI\n"),
        block(join(workspace, "AGENTS.md"), "rule: workspace AGENTS\n"),
        block(join(mid, ".agents/rules/m.md"), "rule: mid m\n"),
        block(join(workspace, ".agents/GEMINI.md"), "rule: workspace dot-agents GEMINI\n"),
        block(join(workspace, ".agents/rules/w.md"), "rule: workspace w\n"),
        block(join(home, ".gemini/config/rules/global.md"), "rule: global\n"),
      ].join(
        "",
      )}${CONDITIONAL}- file://${join(repo, ".agents/rules/r.md")}: Root decision.\n- file://${join(workspace, ".agents/rules/x.md")}: Workspace decision.\n\n</user_rules>\n`,
    );
  });
});

// The probe laid a 29,215-byte file of 400 lines of 73 bytes behind a 15-byte heading: agy kept the heading and
// 328 lines (23,958 bytes) and wrote the rest's count; a standalone file's frontmatter stayed as it was.
test("a rule file past 24,000 bytes is cut to the whole lines that fit with a marker counting the rest, a standalone file keeps its frontmatter, and a folder rule loses its own", async () => {
  await withScratch((dir) => {
    const lines = Array.from(
      { length: 400 },
      (_, index) =>
        `line ${String(index).padStart(5, "0")} of the big rule file, padding padding padding padding padding\n`,
    );
    const big = `rule: big file\n${lines.join("")}`;
    const home = join(dir, "home");
    mkdirSync(home);
    lay(dir, {
      "workspace/AGENTS.md": big,
      "workspace/GEMINI.md": "---\ndescription: A described rule.\n---\nrule: with frontmatter\n",
      "workspace/.agents/rules/always.md": "---\ntrigger: always_on\n---\nrule: body alone\n",
    });
    const workspace = join(dir, "workspace");

    expect(Buffer.byteLength(big)).toBe(29_215);
    expect(rulesBlock({ home, userHome: home, workspace, tree: workspace })).toBe(
      `<user_rules>\n${PREAMBLE}${[
        block(
          join(workspace, "AGENTS.md"),
          `rule: big file\n${lines.slice(0, 328).join("")}`.slice(0, -1) +
            "\n<truncated 5257 bytes>",
        ),
        block(
          join(workspace, "GEMINI.md"),
          "---\ndescription: A described rule.\n---\nrule: with frontmatter\n",
        ),
        block(join(workspace, ".agents/rules/always.md"), "rule: body alone\n"),
      ].join("")}</user_rules>\n`,
    );
  });
});

// Measured name collisions (45 shared names across ten roots on 1.6.5 and 1.6.6): the CLI root over every other,
// the gemini root next, then the repository root down to the workspace with `.agent/skills` before `.agents/skills`
// in each directory, then the config root, then the cross-tool root; a folder names a skill without a name, and a
// skill without a description is listed with none.
test("the skills come from the CLI roots, the directories from the repository root down with the legacy folder first, and the personal roots, the first root keeping a shared name", async () => {
  await withScratch((dir) => {
    const placement = probeTree(dir);
    lay(dir, {
      "repo/workspace/.agents/skills/dup-skill/SKILL.md": skill("dup-skill", "From the workspace."),
      "home/.gemini/config/skills/dup-skill/SKILL.md": skill("dup-skill", "From config skills."),
      "repo/workspace/.agent/skills/legacy-first/SKILL.md": skill(
        "legacy-first",
        "From the workspace's legacy folder.",
      ),
      "repo/workspace/.agents/skills/legacy-first/SKILL.md": skill(
        "legacy-first",
        "From the workspace.",
      ),
      "repo/.agents/skills/root-first/SKILL.md": skill("root-first", "From the repository root."),
      "repo/workspace/.agents/skills/root-first/SKILL.md": skill(
        "root-first",
        "From the workspace.",
      ),
      "repo/.agent/skills/root-legacy/SKILL.md": skill(
        "root-legacy",
        "From the repository root's legacy folder.",
      ),
      "repo/workspace/.agent/skills/root-legacy/SKILL.md": skill(
        "root-legacy",
        "From the workspace's legacy folder.",
      ),
      "home/.gemini/antigravity-cli/skills/cli-dup/SKILL.md": skill(
        "cli-dup",
        "From the cli root.",
      ),
      "home/.gemini/skills/cli-dup/SKILL.md": skill("cli-dup", "From the gemini root."),
      "home/.gemini/config/skills/cfg-vs-cli/SKILL.md": skill("cfg-vs-cli", "From config skills."),
      "home/.gemini/antigravity-cli/skills/cfg-vs-cli/SKILL.md": skill(
        "cfg-vs-cli",
        "From the cli root.",
      ),
      "home/.gemini/config/skills/same-name/SKILL.md": skill("same-name", "From config skills."),
      "home/.agents/skills/same-name/SKILL.md": skill("same-name", "From dot-agents skills."),
    });

    const found = new Map(
      placementSkills(skillRoots(placement)).map(
        (entry) => [entry.name, entry.description] as const,
      ),
    );
    expect(found).toEqual(
      new Map([
        ["cli-skill", "CLI root."],
        ["cli-dup", "From the cli root."],
        ["cfg-vs-cli", "From the cli root."],
        ["gemini-skill", "Gemini root."],
        ["ws-skill", "Skill ws-skill."],
        ["nodesc-skill", ""],
        ["unnamed", "Named by its folder."],
        ["dup-skill", "From the workspace."],
        ["legacy-skill", "Legacy folder."],
        ["legacy-first", "From the workspace's legacy folder."],
        ["root-first", "From the repository root."],
        ["root-legacy", "From the repository root's legacy folder."],
        ["parent-skill", "Skill parent-skill."],
        ["personal-skill", "Personal."],
        ["same-name", "From config skills."],
        ["crosstool-skill", "Cross-tool."],
      ]),
    );
    expect(
      placementSkills(skillRoots(placement)).find((entry) => entry.name === "unnamed")?.path,
    ).toBe(join(placement.workspace, ".agents/skills/unnamed/SKILL.md"));
  });
});

// A live run lays under the sandbox's home what placementPaths names; a root the discovery reads but the list
// does not name would be read by the derive and missed by the live turn.
test("every home path the rules and skills come from is one the placement paths name", async () => {
  await withScratch((dir) => {
    const placement = probeTree(dir);
    const under = (path: string): boolean =>
      HOME_PATHS.some(
        (entry) =>
          path.startsWith(`${join(placement.home, entry.path)}/`) ||
          path === join(placement.home, entry.path),
      );
    const homeRules = [...(rulesBlock(placement) ?? "").matchAll(/<RULE\[([^\]]+)\]>/g)]
      .map((match) => match[1] as string)
      .filter((tag) => tag.startsWith(placement.home));
    const homeSkills = placementSkills(skillRoots(placement))
      .map((entry) => entry.path)
      .filter((path) => path.startsWith(placement.home));

    expect(HOME_PATHS.every((entry) => entry.root === "home")).toBe(true);
    expect(homeRules.length + homeSkills.length).toBe(1 + 4);
    expect([...homeRules, ...homeSkills].filter((path) => !under(path))).toEqual([]);
  });
});

// The rules are read under the tree and named where the harness has them, at the claim a live run shows the tree at.
test("the rules block reads the workspace's files under the tree and names them under the workspace the session claims", async () => {
  await withScratch((dir) => {
    lay(dir, { "tree/AGENTS.md": "rule: claimed\n" });
    const home = join(dir, "home");
    const placement = {
      home,
      userHome: home,
      workspace: "/home/example/project",
      tree: join(dir, "tree"),
    };

    expect(rulesBlock(placement)).toBe(
      `<user_rules>\n${PREAMBLE}${block("/home/example/project/AGENTS.md", "rule: claimed\n")}</user_rules>\n`,
    );
  });
});
