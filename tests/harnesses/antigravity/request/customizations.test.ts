// The rules block and the skills list are rebuilt from the placement as agy 1.6.5 builds them, measured inside the
// fence with a file at every location the docs name: a root left out, an order swapped, a trigger honored that agy
// ignores, a cut at the wrong byte, or a name collision resolved the other way would pass every other test and only
// show as a live diff.
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  HOME_PATHS,
  placementSkills,
  rulesBlock,
  skillRoots,
} from "../../../../src/harnesses/antigravity/request/customizations.ts";
import type { Placement } from "../../../../src/harnesses/contract/records/records.ts";
import { repositoryDirectories, within } from "../../../../src/shared/fs.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { withVariable } from "../../../helpers/host/env.ts";
import { layUnder } from "../../../helpers/host/fs.ts";
import { withScratch } from "../harness/shared.ts";

setDefaultTimeout(STORE_CAP);

const PREAMBLE =
  "The following are user-defined rules that you MUST ALWAYS FOLLOW WITHOUT ANY EXCEPTION. These rules take precedence over any other instructions.\n" +
  "Review them carefully and always take them into account when you generate responses and code:\n";
const CONDITIONAL =
  "The following are conditional rules, formatted as: - [absolute path]: [description].\n" +
  "The description provides conditions under which the rule applies. If you believe a rule should apply, view the file for further instructions.\n";

function skill(name: string, description?: string): string {
  const line = description === undefined ? "" : `description: ${description}\n`;

  return `---\nname: ${name}\n${line}---\n\n# ${name}\n`;
}

function block(tag: string, text: string): string {
  return `<RULE[${tag}]>\n${text}\n</RULE[${tag}]>\n`;
}

const ALWAYS = (text: string): string => `---\ntrigger: always_on\n---\n${text}\n`;
const DECIDE = (text: string, description: string): string =>
  `---\ntrigger: model_decision\ndescription: ${description}\n---\n${text}\n`;
const manifest = (entries: unknown[], extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ entries, ...extra });

/** The tags of the rules block in order, and the conditional list's paths. */
function tagsOf(placement: Placement): { readonly tags: string[]; readonly conditional: string[] } {
  const text = rulesBlock(placement) ?? "";

  return {
    tags: [...text.matchAll(/<RULE\[([^\]]+)\]>/g)].map((match) => match[1] as string),
    conditional: [...text.matchAll(/^- file:\/\/([^:]+):/gm)].map((match) => match[1] as string),
  };
}

/** The skills of a placement by name, each its description and path. */
function skillsOf(placement: Placement): Map<string, { description: string; path: string }> {
  return new Map(
    placementSkills(skillRoots(placement)).map((skill) => [
      skill.name,
      { description: skill.description, path: skill.path },
    ]),
  );
}

/** A repository root above the workspace, the workspace, and a home, each holding the files the probe laid. */
function probeTree(dir: string): Placement {
  const home = join(dir, "home");
  const workspace = join(dir, "repo", "workspace");
  layUnder(dir, {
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

  return placedAt(home, workspace);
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
    layUnder(dir, {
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
    const at = (workspace: string) => rulesBlock(placedAt(home, workspace));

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
    layUnder(dir, {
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
    expect(rulesBlock(placedAt(home, join(dir, "a", "repo")))).toBe(
      `<user_rules>\n${PREAMBLE}${block(join(dir, "a", "repo", "AGENTS.md"), "rule: root\n")}</user_rules>\n`,
    );
    expect(rulesBlock(placedAt(home, join(dir, "b", "workspace")))).toBe(
      `<user_rules>\n${PREAMBLE}${block(join(dir, "b", "workspace", "AGENTS.md"), "rule: workspace no git\n")}</user_rules>\n`,
    );
    expect(rulesBlock(placedAt(home, join(dir, "home")))).toBeUndefined();
  });
});

// Measured on 1.6.5 and 1.6.6 with a repository root, a directory between, and the workspace, a file at every
// location in each: a directory's AGENTS.md and GEMINI.md come before the directory above's rule folders, which
// come before its own `.agents/AGENTS.md` and `.agents/GEMINI.md`; the workspace's rule folders close the list.
test("with directories above the workspace, each directory's top files precede the parent's rule folders, which precede its own .agents files", async () => {
  await withScratch((dir) => {
    layUnder(dir, {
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

    expect(rulesBlock(placedAt(home, workspace))).toBe(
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
    layUnder(dir, {
      "workspace/AGENTS.md": big,
      "workspace/GEMINI.md": "---\ndescription: A described rule.\n---\nrule: with frontmatter\n",
      "workspace/.agents/rules/always.md": "---\ntrigger: always_on\n---\nrule: body alone\n",
    });
    const workspace = join(dir, "workspace");

    expect(Buffer.byteLength(big)).toBe(29_215);
    expect(rulesBlock(placedAt(home, workspace))).toBe(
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
    layUnder(dir, {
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
    layUnder(dir, { "tree/AGENTS.md": "rule: claimed\n" });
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

// Measured on 1.6.7 in the fence: the personal folder's top files follow the workspace's, the home's rule folder
// comes between them and the personal `.agents` files, and the personal folder's own rule folders close the list;
// its skills win over every directory's and lose to the CLI's shared root.
test(
  [
    "the repository's personal folder is read after the workspace: its top files, then the home's",
    "rule folder and the nested files, its .agents files, its manifests and its own folders; its",
    "skills stand after the CLI roots and before every directory's",
  ].join(" "),
  async () => {
    await withVariable("USER", "example-user", () =>
      withScratch((dir) => {
        const repo = join(dir, "repo");
        const home = join(dir, "home");
        const personal = join(repo, "people", "example-user");
        layUnder(dir, {
          "repo/.git/HEAD": "ref: refs/heads/main\n",
          "repo/AGENTS.md": "rule: workspace\n",
          "repo/.agents/rules/w.md": ALWAYS("rule: workspace folder"),
          "repo/.gemini/config.json": JSON.stringify({
            personal_customization_dir: "people/{user}",
          }),
          "repo/people/example-user/AGENTS.md": "rule: personal top\n",
          "repo/people/example-user/.agents/GEMINI.md": "rule: personal dot\n",
          "repo/people/example-user/.agent/rules/legacy.md": ALWAYS("rule: personal legacy"),
          "repo/people/example-user/.agents/rules/p.md": ALWAYS("rule: personal folder"),
          "repo/people/example-user/.agents/rules.json": manifest([
            { path: "people/example-user/pvendor" },
            { path: "beside-only" },
          ]),
          "repo/people/example-user/pvendor/pv.md": ALWAYS("rule: personal manifest"),
          "repo/.agents/rules.json": manifest([
            { path: ".agents/rules", include_only: ["nested/deep.md"] },
          ]),
          "repo/.agents/rules/nested/deep.md": ALWAYS("rule: nested, after the home's folder"),
          "repo/people/example-user/beside-only/b.md": ALWAYS(
            "rule: never, since personal paths start at the root",
          ),
          "repo/people/example-user/.agents/skills/dup/SKILL.md": skill("dup", "Personal."),
          "repo/.agents/skills/dup/SKILL.md": skill("dup", "Workspace."),
          "repo/people/example-user/.agent/skills/dup2/SKILL.md": skill("dup2", "Personal legacy."),
          "repo/.agents/skills/dup2/SKILL.md": skill("dup2", "Workspace."),
          "repo/people/example-user/.agents/skills.json": manifest([
            { path: "people/example-user/pskills" },
          ]),
          "repo/people/example-user/pskills/pm/SKILL.md": skill("pm", "Personal manifest."),
          "home/.gemini/skills/dup/SKILL.md": skill("dup", "Shared CLI root."),
          "home/.gemini/config/skills/dup2/SKILL.md": skill("dup2", "Config root."),
          "home/.gemini/config/rules/h.md": ALWAYS("rule: home folder"),
        });
        const placement: Placement = { home, userHome: home, workspace: repo, tree: repo };

        expect(tagsOf(placement).tags).toEqual([
          join(repo, "AGENTS.md"),
          join(repo, ".agents/rules/w.md"),
          join(personal, "AGENTS.md"),
          join(home, ".gemini/config/rules/h.md"),
          join(repo, ".agents/rules/nested/deep.md"),
          join(personal, ".agents/GEMINI.md"),
          join(personal, "pvendor/pv.md"),
          join(personal, ".agent/rules/legacy.md"),
          join(personal, ".agents/rules/p.md"),
        ]);
        const skills = skillsOf(placement);
        expect(skills.get("dup")?.description).toBe("Shared CLI root.");
        expect(skills.get("dup2")?.description).toBe("Personal legacy.");
        expect(skills.get("pm")?.path).toBe(join(personal, "pskills/pm/SKILL.md"));

        // A personal folder that is no directory adds nothing; one that is the repository root, a directory walked
        // already, is read once, as the external-run reader counts it.
        const without = [
          join(repo, "AGENTS.md"),
          join(repo, ".agents/rules/w.md"),
          join(home, ".gemini/config/rules/h.md"),
          join(repo, ".agents/rules/nested/deep.md"),
        ];
        layUnder(dir, {
          "repo/.gemini/config.json": JSON.stringify({
            personal_customization_dir: "people/nobody",
          }),
        });
        expect(tagsOf(placement).tags).toEqual(without);
        expect(skillsOf(placement).get("dup2")?.description).toBe("Workspace.");
        layUnder(dir, {
          "repo/.gemini/config.json": JSON.stringify({ personal_customization_dir: "." }),
        });
        expect(tagsOf(placement).tags).toEqual(without);
      }),
    );
  },
);

// Measured on 1.6.7 in the fence with entries in every shape: the manifest's files follow the directory's `.agents`
// files and precede its rule folders, grouped by folder in path order, a file entry among them by its folder; the
// nested items `include_only` names trail every folder and reach no further than the repository; the names match
// with or without `.md`, on a file entry too, a nested item by its relative path or its name; a manifest-wide
// `exclude` hides the standard folder's file and a nested item too; an empty `include_only` keeps everything; an
// entry naming the standard folder adds nothing of its own, whose `AGENTS.md` still needs a trigger; a file a
// standard location lists, named by a file entry or through `.`, goes where the location lists it alone.
test(
  [
    "a rules manifest's files stand after the .agents files in path order, a file entry among them,",
    "the nested items last, exclude and include_only matching with or without .md, by relative path",
    "on a nested item, a manifest-wide exclude reaching the folder",
  ].join(" "),
  async () => {
    await withScratch((dir) => {
      const ws = join(dir, "ws");
      const home = join(dir, "home");
      layUnder(ws, {
        "AGENTS.md": "rule: top\n",
        ".agents/AGENTS.md": "rule: dot\n",
        ".agents/rules.json": manifest(
          [
            { path: "zdir" },
            { path: "bdir", exclude: ["x.md", "y"] },
            { path: "cfile.md" },
            { path: "adir/one.md" },
            { path: "dfile.md", exclude: ["dfile"] },
            {
              path: "only",
              include_only: [
                "keep.md",
                "nested/deep.md/",
                "nested/other",
                "nested/gone",
                "nested/rel.md",
                "nested/rel2",
                "nested/wide",
                "../../escape.md",
              ],
              exclude: ["gone", "nested/rel", "nested/rel2.md"],
            },
            { path: ".agents/rules", include_only: ["f1.md"] },
            { path: "missing" },
            { path: "edir", include_only: [] },
            { path: "tdir/" },
            { path: ".agents/rules/f1.md" },
            { path: ".", include_only: ["AGENTS.md", "cfile.md"] },
          ],
          { exclude: ["g.md", "nested/wide.md"] },
        ),
        "zdir/0.md": ALWAYS("rule: zdir"),
        "zdir/AGENTS.md": "rule: zdir agents file, always on\n",
        "zdir/bare.md": "rule: no frontmatter, nothing\n",
        "zdir/manual.md": "---\ntrigger: manual\n---\nrule: manual, nothing\n",
        "zdir/decide.md": DECIDE("rule: decide", "When deciding."),
        "bdir/a.md": ALWAYS("rule: bdir a"),
        "bdir/x.md": ALWAYS("rule: excluded with .md"),
        "bdir/y.md": ALWAYS("rule: excluded without .md"),
        "bdir/g.md": ALWAYS("rule: hidden everywhere"),
        "cfile.md": ALWAYS("rule: a file entry"),
        "adir/one.md": ALWAYS("rule: a file entry in a folder"),
        "adir/two.md": ALWAYS("rule: never, the entry is one file"),
        "only/keep.md": ALWAYS("rule: kept"),
        "only/drop.md": ALWAYS("rule: never, not included"),
        "only/nested/deep.md": ALWAYS("rule: nested deep"),
        "only/nested/other.md": ALWAYS("rule: nested other, without .md"),
        ".agents/rules/f1.md": ALWAYS("rule: folder f1"),
        ".agents/rules/f2.md": ALWAYS("rule: folder f2"),
        ".agents/rules/g.md": ALWAYS("rule: hidden in the folder too"),
        ".agents/rules/AGENTS.md": "rule: never, a rule folder's file needs a trigger\n",
        "dfile.md": ALWAYS("rule: never, excluded by its own name"),
        "only/nested/gone.md": ALWAYS("rule: never, a nested item excluded by name"),
        "only/nested/rel.md": ALWAYS("rule: never, a nested item excluded by relative path"),
        "only/nested/rel2.md": ALWAYS("rule: never, excluded by relative path with .md"),
        "only/nested/wide.md": ALWAYS("rule: never, excluded manifest-wide by relative path"),
        "edir/e.md": ALWAYS("rule: an empty include_only keeps everything"),
        "tdir/t.md": ALWAYS("rule: under a trailing separator, cleaned"),
      });
      layUnder(dir, { "escape.md": ALWAYS("rule: never, above the repository") });
      const placement: Placement = { home, userHome: home, workspace: ws, tree: ws };

      const { tags, conditional } = tagsOf(placement);
      expect(tags).toEqual([
        join(ws, "AGENTS.md"),
        join(ws, ".agents/AGENTS.md"),
        join(ws, "cfile.md"),
        join(ws, "adir/one.md"),
        join(ws, "bdir/a.md"),
        join(ws, "edir/e.md"),
        join(ws, "only/keep.md"),
        join(ws, "tdir/t.md"),
        join(ws, "zdir/0.md"),
        join(ws, "zdir/AGENTS.md"),
        join(ws, ".agents/rules/f1.md"),
        join(ws, ".agents/rules/f2.md"),
        join(ws, "only/nested/deep.md"),
        join(ws, "only/nested/other.md"),
      ]);
      expect(conditional).toEqual([join(ws, "zdir/decide.md")]);
    });
  },
);

// Measured on 1.6.7: a relative entry stands beside the folder's directory, else from the repository root; an
// absolute path inside the repository is read, one outside it or under `~` adds nothing; a folder the root's and
// the workspace's manifests both name goes once, where the root names it; all four folder spellings hold a
// manifest; a manifest inheriting another refuses the derive, which follows none.
test("a rules manifest's paths resolve beside the folder's directory, else from the root; one outside the repository adds nothing, one named twice goes once; every folder spelling holds a manifest; inherits refuses", async () => {
  await withScratch((dir) => {
    const repo = join(dir, "repo");
    const sub = join(repo, "sub");
    const home = join(dir, "home");
    layUnder(dir, {
      "repo/.git/HEAD": "ref: refs/heads/main\n",
      "repo/.agents/rules.json": manifest([{ path: "root-rules" }, { path: "shared" }]),
      "repo/root-rules/rr.md": ALWAYS("rule: root manifest"),
      "repo/shared/s.md": ALWAYS("rule: root shared"),
      "repo/.agents/rules/rf.md": ALWAYS("rule: root folder"),
      "repo/sub/.agents/rules.json": manifest([
        { path: "shared" },
        { path: "only-at-root" },
        { path: join(repo, "absolute") },
        { path: join(repo, "root-rules") },
        { path: "~/home-rules" },
        { path: join(dir, "outside") },
      ]),
      "repo/sub/shared/s.md": ALWAYS("rule: sub shared, beside"),
      "repo/only-at-root/o.md": ALWAYS("rule: only at root, the fallback"),
      "repo/absolute/abs.md": ALWAYS("rule: absolute inside"),
      "repo/sub/.agent/rules.json": manifest([{ path: "legacy-vendor" }]),
      "repo/sub/legacy-vendor/lv.md": ALWAYS("rule: legacy spelling"),
      "repo/sub/_agents/rules.json": manifest([{ path: "under-vendor" }]),
      "repo/sub/under-vendor/uv.md": ALWAYS("rule: underscore spelling"),
      "repo/sub/_agent/rules.json": manifest([{ path: "under-legacy" }]),
      "repo/sub/under-legacy/ul.md": ALWAYS("rule: underscore legacy spelling"),
      "repo/sub/.agents/rules/sf.md": ALWAYS("rule: sub folder"),
      "home/home-rules/h.md": ALWAYS("rule: never, under the home"),
      "outside/o.md": ALWAYS("rule: never, outside the repository"),
    });
    const placement: Placement = { home, userHome: home, workspace: sub, tree: sub };

    expect(tagsOf(placement).tags).toEqual([
      join(repo, "root-rules/rr.md"),
      join(repo, "shared/s.md"),
      join(repo, ".agents/rules/rf.md"),
      join(repo, "absolute/abs.md"),
      join(repo, "only-at-root/o.md"),
      join(sub, "legacy-vendor/lv.md"),
      join(sub, "shared/s.md"),
      join(sub, "under-legacy/ul.md"),
      join(sub, "under-vendor/uv.md"),
      join(sub, ".agents/rules/sf.md"),
    ]);

    layUnder(dir, {
      "repo/sub/.agents/rules.json": manifest([], {
        inherits: [{ path: "shared/.agents/rules.json" }],
      }),
    });
    expect(() => rulesBlock(placement)).toThrow(
      `${join(sub, ".agents/rules.json")} inherits another manifest, which the derive does not follow; run with --live`,
    );
  });
});

// Measured on 1.6.7: a skills manifest's entries follow the directory's two skill folders, in the order of the
// paths they resolve to, a single skill's by its own; a folder holding a SKILL.md is one skill, its own names
// keeping it; a nested `include_only` item names its folder, excluded by its relative path or its name, and
// reaches no further than the repository, a `.` or `..` item nowhere; an empty `include_only` keeps everything; a
// manifest-wide `exclude` hides a standard folder's skill and not a CLI root's; a package named in `include_only`
// or as an entry itself lists its highest version, or its first version folder by name where a `stable` link
// resolves to a directory, whatever it names, a dangling link or a `stable` file changing nothing and a `stable`
// directory listing nothing, while a versioned package no manifest names lists nothing; a skills manifest
// inheriting another refuses the skills alone.
test(
  [
    "a skills manifest's entries follow the directory's skill folders in the order of their paths: a",
    "skill folder itself, a folder of skills as its names keep them, a nested item, a named package",
    "at its highest version or, beside a stable link, its first by name; a versioned package unnamed",
    "lists nothing",
  ].join(" "),
  async () => {
    await withScratch((dir) => {
      const ws = join(dir, "ws");
      const home = join(dir, "home");
      layUnder(dir, {
        "ws/.agents/skills.json": manifest(
          [
            { path: "zvendor" },
            { path: "z-single" },
            { path: "avendor", exclude: ["ex"] },
            {
              path: ".agents/skills",
              include_only: [
                "nested/deep",
                "nested/gone/",
                "nested/gone2",
                "nested/wide",
                "nested/npkg",
                "pkg",
                "linked",
                "dangle",
                "filed",
                "../../../escape",
                "..",
                "../",
                ".",
                "./",
              ],
              exclude: ["nested/gone", "gone2"],
            },
            { path: "single-skill" },
            { path: "dropped-single", exclude: ["dropped-single"] },
            { path: "evendor", include_only: [] },
            { path: "tvendor/" },
            { path: ".", include_only: ["..", "."] },
            { path: "dpkg" },
            { path: "dpkg2", include_only: ["1.0.0", "dpkg2"] },
            { path: "~/home-skills" },
          ],
          { exclude: ["hidden", "hidden2", "nested/wide"] },
        ),
        "ws/zvendor/shared/SKILL.md": skill("shared", "Zvendor."),
        "ws/zvendor/unnamed-pkg/1.0.0/SKILL.md": skill(
          "unnamed-pkg",
          "Never, a package no manifest names.",
        ),
        "ws/z-single/SKILL.md": skill("shared", "A single skill entry, sorted by its own path."),
        "ws/avendor/shared/SKILL.md": skill("shared", "Avendor, first by path."),
        "ws/avendor/ex/SKILL.md": skill("ex", "Excluded."),
        "ws/avendor/vs/SKILL.md": skill("vs", "Vendor skill."),
        "ws/avendor/noname/SKILL.md": "---\ndescription: Named by its folder.\n---\nBody.\n",
        "ws/.agent/skills/dup2/SKILL.md": skill("dup2", "Legacy folder."),
        "ws/avendor/dup2/SKILL.md": skill("dup2", "Avendor."),
        "ws/.agents/skills/nested/deep/SKILL.md": skill("deep", "Nested deep."),
        "ws/.agents/skills/nested/shallow/SKILL.md": skill("shallow", "Never, not named."),
        "ws/.agents/skills/nested/gone/SKILL.md": skill(
          "gone",
          "Never, excluded by relative path.",
        ),
        "ws/.agents/skills/nested/gone2/SKILL.md": skill("gone2", "Never, excluded by name."),
        "ws/.agents/skills/nested/wide/SKILL.md": skill("wide", "Never, hidden by relative path."),
        "ws/.agents/skills/nested/npkg/1.0.0/SKILL.md": skill(
          "npkg",
          "Nested package, version one.",
        ),
        "ws/.agents/skills/nested/npkg/2.0.0/SKILL.md": skill(
          "npkg",
          "Nested package, version two.",
        ),
        "ws/.agents/skills/pkg/1.0.0/SKILL.md": skill("pkg", "Version one."),
        "ws/.agents/skills/pkg/2.0.0/SKILL.md": skill("pkg", "Version two."),
        "ws/.agents/skills/pkg/v0.9.0/SKILL.md": skill("pkg", "Version zero nine."),
        "ws/.agents/skills/pkg/v3.0.0/SKILL.md": skill(
          "pkg",
          "Version three, v-prefixed, the highest.",
        ),
        "ws/.agents/skills/linked/10.0.0/SKILL.md": skill("linked", "Version ten, first by name."),
        "ws/.agents/skills/linked/2.0.0/SKILL.md": skill(
          "linked",
          "Version two, the lowest, linked.",
        ),
        "ws/.agents/skills/linked/20.0.0/SKILL.md": skill("linked", "Version twenty, the highest."),
        "ws/.agents/skills/linked/0first/SKILL.md": skill("linked", "Never, no version."),
        "ws/.agents/skills/dangle/1.0.0/SKILL.md": skill("dangle", "Version one."),
        "ws/.agents/skills/dangle/2.0.0/SKILL.md": skill("dangle", "Version two, the highest."),
        "ws/.agents/skills/filed/1.0.0/SKILL.md": skill("filed", "Version one."),
        "ws/.agents/skills/filed/2.0.0/SKILL.md": skill(
          "filed",
          "Version two, beside a stable file.",
        ),
        "ws/.agents/skills/filed/stable": "a regular file, no link\n",
        "ws/dpkg/1.0.0/SKILL.md": skill("dpkg", "A package as the entry, version one."),
        "ws/dpkg/2.0.0/SKILL.md": skill("dpkg", "A package as the entry, version two."),
        "ws/dpkg2/1.0.0/SKILL.md": skill(
          "dpkg2",
          "A package as the entry, the version include_only names.",
        ),
        "ws/dpkg2/2.0.0/SKILL.md": skill("dpkg2", "Never, the highest, unnamed."),
        "ws/.agents/skills/other/1.2.0/SKILL.md": skill("other", "Never, unnamed package."),
        "ws/.agents/SKILL.md": skill("up", "Never, a dot-dot item."),
        "ws/evendor/ev/SKILL.md": skill("ev", "An empty include_only keeps everything."),
        "ws/tvendor/tskill/SKILL.md": skill("tskill", "Under a trailing separator, cleaned."),
        "ws/SKILL.md": skill("ws-self", "Never, a dot item."),
        "ws/.agents/skills/hidden2/SKILL.md": skill("hidden2", "Never, hidden everywhere."),
        "ws/single-skill/SKILL.md": skill("single", "A skill folder as the entry."),
        "ws/dropped-single/SKILL.md": skill("dropped", "Never, excluded by its own name."),
        "home/home-skills/hs/SKILL.md": skill("hs", "Never, under the home."),
        "home/.gemini/antigravity-cli/skills/hidden/SKILL.md": skill("hidden", "CLI root, exempt."),
        "escape/SKILL.md": skill("escape", "Never, above the repository."),
      });
      symlinkSync("2.0.0", join(ws, ".agents/skills/linked/stable"));
      symlinkSync("9.9.9", join(ws, ".agents/skills/dangle/stable"));
      const placement: Placement = { home, userHome: home, workspace: ws, tree: ws };

      const skills = skillsOf(placement);
      expect(
        [...skills.entries()].map(([name, entry]) => [name, entry.description]).sort(),
      ).toEqual([
        ["dangle", "Version two, the highest."],
        ["deep", "Nested deep."],
        ["dpkg", "A package as the entry, version two."],
        ["dpkg2", "A package as the entry, the version include_only names."],
        ["dup2", "Legacy folder."],
        ["ev", "An empty include_only keeps everything."],
        ["filed", "Version two, beside a stable file."],
        ["hidden", "CLI root, exempt."],
        ["linked", "Version ten, first by name."],
        ["noname", "Named by its folder."],
        ["npkg", "Nested package, version two."],
        ["pkg", "Version three, v-prefixed, the highest."],
        ["shared", "Avendor, first by path."],
        ["single", "A skill folder as the entry."],
        ["tskill", "Under a trailing separator, cleaned."],
        ["vs", "Vendor skill."],
      ]);
      expect(skills.get("pkg")?.path).toBe(join(ws, ".agents/skills/pkg/v3.0.0/SKILL.md"));
      expect(skills.get("linked")?.path).toBe(join(ws, ".agents/skills/linked/10.0.0/SKILL.md"));
      expect(skills.get("tskill")?.path).toBe(join(ws, "tvendor/tskill/SKILL.md"));
      // A `.` or `..` item selects no root at all, so the splice is handed nothing above the tree or the home; the
      // standard roots, whose lines the probe's prompt carries, are the home's and the workspace's folders alone.
      const roots = skillRoots(placement);
      expect(roots.every((root) => within(ws, root.named) || within(home, root.named))).toBe(true);
      expect(
        roots.flatMap((root) => (root.kind === "folder" && root.standard ? [root.named] : [])),
      ).toEqual([
        join(home, ".gemini/antigravity-cli/skills"),
        join(home, ".gemini/skills"),
        join(ws, ".agent/skills"),
        join(ws, ".agents/skills"),
        join(home, ".gemini/config/skills"),
        join(home, ".agents/skills"),
      ]);
      expect(skills.get("single")?.path).toBe(join(ws, "single-skill/SKILL.md"));
      expect(skills.get("deep")?.path).toBe(join(ws, ".agents/skills/nested/deep/SKILL.md"));
      expect(skills.get("npkg")?.path).toBe(join(ws, ".agents/skills/nested/npkg/2.0.0/SKILL.md"));

      // A `stable` link to a file is unmeasured and refuses by name.
      unlinkSync(join(ws, ".agents/skills/linked/stable"));
      symlinkSync("10.0.0/SKILL.md", join(ws, ".agents/skills/linked/stable"));
      expect(() => skillsOf(placement)).toThrow(
        `${join(ws, ".agents/skills/linked/stable")} is neither a directory, a file, nor a link to a directory, and which version agy then lists is unmeasured; run with --live`,
      );
      // A `stable` directory lists nothing of its package (measured: neither the highest version nor the folder).
      unlinkSync(join(ws, ".agents/skills/linked/stable"));
      mkdirSync(join(ws, ".agents/skills/linked/stable"));
      expect(skillsOf(placement).has("linked")).toBe(false);

      // An entry at a folder holding version folders beside other skill folders is a folder of skills (measured:
      // both listed, the version folder by its frontmatter name); a nameless package version is named by its package.
      layUnder(ws, {
        ".agents/skills.json": manifest([{ path: "mixed" }, { path: "noname" }]),
        "mixed/1.0.0/SKILL.md": skill("mixed", "A version folder."),
        "mixed/tool/SKILL.md": skill("tool", "A skill folder beside it."),
        "noname/2.0.0/SKILL.md": "---\ndescription: Named by the package.\n---\nBody.\n",
      });
      const mixed = skillsOf(placement);
      expect(mixed.get("mixed")).toEqual({
        description: "A version folder.",
        path: join(ws, "mixed/1.0.0/SKILL.md"),
      });
      expect(mixed.get("tool")).toEqual({
        description: "A skill folder beside it.",
        path: join(ws, "mixed/tool/SKILL.md"),
      });
      expect(mixed.get("noname")).toEqual({
        description: "Named by the package.",
        path: join(ws, "noname/2.0.0/SKILL.md"),
      });

      // A skills manifest inheriting another refuses the skills, and the rules read nothing of it.
      layUnder(ws, {
        ".agents/skills.json": manifest([], { inherits: [{ path: "shared/.agents/skills.json" }] }),
      });
      expect(() => skillsOf(placement)).toThrow(
        `${join(ws, ".agents/skills.json")} inherits another manifest, which the derive does not follow; run with --live`,
      );
      expect(rulesBlock(placement)).toBeUndefined();
    });
  },
);

// agy resolves an absolute entry in its own workspace, so one is read where the laid tree stands only when it lies
// inside the repository as agy sees it; the laid tree's own host path is a spelling agy never sees (measured on
// 1.6.7: an entry outside the repository contributes nothing).
test("an absolute manifest entry is read only inside the repository as agy sees it: the claimed path yes, the laid tree's host path and an unrelated path no, for rules and skills alike", async () => {
  await withScratch((dir) => {
    const tree = join(dir, "laid");
    const home = join(dir, "home");
    const claimed = "/project/alpha";
    layUnder(tree, {
      ".git/HEAD": "ref: refs/heads/main\n",
      "vendor/AGENTS.md": "rule: the vendor's top file\n",
      "vendor/SKILL.md": skill("vendor-skill", "The vendor folder as one skill."),
    });
    const placement: Placement = { home, userHome: home, workspace: claimed, tree };
    const under = (path: string): { tags: string[]; skills: string[] } => {
      layUnder(tree, {
        ".agents/rules.json": manifest([{ path }]),
        ".agents/skills.json": manifest([{ path }]),
      });

      return { tags: tagsOf(placement).tags, skills: [...skillsOf(placement).keys()] };
    };

    const read = { tags: [join(claimed, "vendor/AGENTS.md")], skills: ["vendor-skill"] };
    const nothing = { tags: [], skills: [] };
    expect(under("vendor")).toEqual(read);
    expect(under(join(claimed, "vendor"))).toEqual(read);
    expect(under(join(tree, "vendor"))).toEqual(nothing);
    expect(under("/unrelated/vendor")).toEqual(nothing);
    // The claim spelled with a doubled separator or a dot segment still contains the entry it names, the emitted
    // paths keeping the claim's spelling; a claim that lies under the tree's own host path is a claim all the same.
    for (const spelled of ["/project//alpha", "/project/./alpha", `${tree}/alpha`]) {
      layUnder(tree, {
        ".agents/rules.json": manifest([{ path: `${spelled}/vendor` }]),
        ".agents/skills.json": manifest([{ path: `${spelled}/vendor` }]),
      });
      const odd: Placement = { ...placement, workspace: spelled };
      expect(tagsOf(odd).tags, spelled).toEqual([`${spelled}/vendor/AGENTS.md`]);
      expect([...skillsOf(odd).keys()], spelled).toEqual(["vendor-skill"]);
    }
    // A relative entry climbing out of the repository adds nothing either (measured on 1.6.7).
    layUnder(dir, {
      "outside/AGENTS.md": "rule: never, above the repository\n",
      "outside/SKILL.md": skill("outside-skill", "Never, above the repository."),
    });
    expect(under("../outside")).toEqual(nothing);
  });
});

// Measured on 1.6.7 with every location filled: the personal manifest's files stand with the directory holding
// them, sorted among its own manifest files; a nested item under an entry at no standard rule folder precedes the
// home's rule folder, one under the standard folder follows it.
test("the personal manifest's files stand with the directory holding them, and a nested item precedes the home's rule folder under an ordinary entry and follows it under the standard folder entry", async () => {
  await withVariable("USER", "example-user", () =>
    withScratch((dir) => {
      const repo = join(dir, "repo");
      const home = join(dir, "home");
      const personal = join(repo, "people", "example-user");
      layUnder(dir, {
        "repo/.git/HEAD": "ref: refs/heads/main\n",
        "repo/AGENTS.md": "rule: workspace\n",
        "repo/.agents/rules/w.md": ALWAYS("rule: workspace folder"),
        "repo/.gemini/config.json": JSON.stringify({ personal_customization_dir: "people/{user}" }),
        "repo/people/example-user/AGENTS.md": "rule: personal top\n",
        "repo/people/example-user/.agents/GEMINI.md": "rule: personal dot\n",
        "repo/people/example-user/.agents/rules/p.md": ALWAYS("rule: personal folder"),
        "repo/people/example-user/.agents/rules.json": manifest([
          { path: "people/example-user/pvendor" },
          { path: "other" },
        ]),
        "repo/people/example-user/pvendor/pv.md": ALWAYS(
          "rule: personal manifest, under the personal folder",
        ),
        "repo/other/x.md": ALWAYS("rule: personal manifest, under the workspace"),
        "repo/.agents/rules.json": manifest([
          { path: "vendor" },
          { path: ".agents/rules", include_only: ["nested/deep.md"] },
          { path: "shared", include_only: ["sub/r.md"] },
        ]),
        "repo/vendor/v.md": ALWAYS("rule: workspace manifest"),
        "repo/.agents/rules/nested/deep.md": ALWAYS("rule: nested under the standard folder"),
        "repo/shared/sub/r.md": ALWAYS("rule: nested under an ordinary entry"),
        "home/.gemini/config/rules/h.md": ALWAYS("rule: home folder"),
      });
      const placement: Placement = { home, userHome: home, workspace: repo, tree: repo };

      expect(tagsOf(placement).tags).toEqual([
        join(repo, "AGENTS.md"),
        join(repo, "other/x.md"),
        join(repo, "vendor/v.md"),
        join(repo, ".agents/rules/w.md"),
        join(personal, "AGENTS.md"),
        join(repo, "shared/sub/r.md"),
        join(home, ".gemini/config/rules/h.md"),
        join(repo, ".agents/rules/nested/deep.md"),
        join(personal, ".agents/GEMINI.md"),
        join(personal, "pvendor/pv.md"),
        join(personal, ".agents/rules/p.md"),
      ]);
    }),
  );
});

// Measured on 1.6.7 with the workspace one directory below the root: the personal folder's top file follows the
// root's rule folders, the personal manifest's files stand with the root or the workspace as each holds them, and
// the workspace's rule folders come last, after the home's folder and the personal manifest's own files; a third
// directory is unmeasured and refuses.
test("under a root above the workspace the personal top file follows the root's folders and the workspace's folders come last; a personal folder under three directories refuses", async () => {
  await withVariable("USER", "example-user", () =>
    withScratch((dir) => {
      const repo = join(dir, "repo");
      const sub = join(repo, "sub");
      const home = join(dir, "home");
      const personal = join(repo, "people", "example-user");
      layUnder(dir, {
        "repo/.git/HEAD": "ref: refs/heads/main\n",
        "repo/AGENTS.md": "rule: root top\n",
        "repo/.agents/rules/rf.md": ALWAYS("rule: root folder"),
        "repo/sub/AGENTS.md": "rule: sub top\n",
        "repo/sub/.agents/rules/sf.md": ALWAYS("rule: sub folder"),
        "repo/sub/.agents/rules.json": manifest([{ path: "subvendor" }]),
        "repo/sub/subvendor/sv.md": ALWAYS("rule: sub manifest"),
        "repo/.gemini/config.json": JSON.stringify({ personal_customization_dir: "people/{user}" }),
        "repo/people/example-user/AGENTS.md": "rule: personal top\n",
        "repo/people/example-user/.agents/rules.json": manifest([
          { path: "rootfolder" },
          { path: "sub/atsub" },
          { path: "people/example-user/inside" },
        ]),
        "repo/rootfolder/r.md": ALWAYS("rule: personal manifest, under the root"),
        "repo/sub/atsub/a.md": ALWAYS("rule: personal manifest, under the workspace"),
        "repo/people/example-user/inside/i.md": ALWAYS(
          "rule: personal manifest, under the personal folder",
        ),
        "home/.gemini/config/rules/h.md": ALWAYS("rule: home folder"),
      });
      const placement: Placement = { home, userHome: home, workspace: sub, tree: sub };

      expect(tagsOf(placement).tags).toEqual([
        join(repo, "AGENTS.md"),
        join(repo, "rootfolder/r.md"),
        join(sub, "AGENTS.md"),
        join(repo, ".agents/rules/rf.md"),
        join(personal, "AGENTS.md"),
        join(sub, "atsub/a.md"),
        join(sub, "subvendor/sv.md"),
        join(home, ".gemini/config/rules/h.md"),
        join(personal, "inside/i.md"),
        join(sub, ".agents/rules/sf.md"),
      ]);

      layUnder(sub, { "deeper/AGENTS.md": "rule: a third directory\n" });
      const deeper = join(sub, "deeper");
      expect(() => rulesBlock({ ...placement, workspace: deeper, tree: deeper })).toThrow(
        "a personal folder under three or more repository directories is unmeasured; run with --live",
      );
    }),
  );
});

// A personal folder named by an absolute path adds nothing, inside the repository or above it (measured on 1.6.7
// with a folder holding a top rule file and a skill in each place); the relative spelling of the same folder reads.
test("a personal folder named by an absolute path adds nothing, inside the repository or above it, where the relative spelling reads", async () => {
  await withScratch((dir) => {
    const repo = join(dir, "repo");
    const home = join(dir, "home");
    layUnder(dir, {
      "repo/.git/HEAD": "ref: refs/heads/main\n",
      "repo/AGENTS.md": "rule: the workspace's top file, the control\n",
      "repo/people/AGENTS.md": "rule: the personal folder's top file\n",
      "repo/people/.agents/skills/pskill/SKILL.md": skill("pskill", "The personal folder's skill."),
      "outside/AGENTS.md": "rule: never, above the repository\n",
      "outside/.agents/skills/oskill/SKILL.md": skill("oskill", "Never, above the repository."),
    });
    const placement: Placement = { home, userHome: home, workspace: repo, tree: repo };
    const naming = (directory: string): { tags: string[]; skills: string[] } => {
      layUnder(repo, {
        ".gemini/config.json": JSON.stringify({ personal_customization_dir: directory }),
      });

      return { tags: tagsOf(placement).tags, skills: [...skillsOf(placement).keys()] };
    };

    expect(naming("people")).toEqual({
      tags: [join(repo, "AGENTS.md"), join(repo, "people/AGENTS.md")],
      skills: ["pskill"],
    });
    expect(naming(join(repo, "people"))).toEqual({ tags: [join(repo, "AGENTS.md")], skills: [] });
    expect(naming(join(dir, "outside"))).toEqual({ tags: [join(repo, "AGENTS.md")], skills: [] });
  });
});

// A home laid inside the claimed workspace keeps its own paths, and a manifest entry under it is inside the
// repository as agy sees it, its nested items too: the rule and the skill an entry's `include_only` names under the
// home are read, as the entry naming their folder directly reads them (the control).
test("a nested item under a home laid inside the claimed workspace is read, as the folder named directly is", async () => {
  await withScratch((dir) => {
    const claimed = join(dir, "project");
    const tree = join(dir, "laid");
    const home = join(claimed, "home");
    layUnder(home, {
      ".gemini/config/skills/pack/team/AGENTS.md": "rule: under the home, nested\n",
      ".gemini/config/skills/pack/team/demo/SKILL.md": skill("demo", "Under the home, nested."),
    });
    const placement: Placement = { home, userHome: home, workspace: claimed, tree };
    const under = (entry: Record<string, unknown>): { tags: string[]; skills: string[] } => {
      layUnder(tree, {
        ".agents/rules.json": manifest([entry]),
        ".agents/skills.json": manifest([entry]),
      });

      return { tags: tagsOf(placement).tags, skills: [...skillsOf(placement).keys()] };
    };

    const read = {
      tags: [join(home, ".gemini/config/skills/pack/team/AGENTS.md")],
      skills: ["demo"],
    };
    expect(under({ path: "~/.gemini/config/skills/pack/team" })).toEqual(read);
    expect(
      under({
        path: "~/.gemini/config/skills/pack",
        include_only: ["team/demo", "team/AGENTS.md"],
      }),
    ).toEqual(read);
    // An absolute item is joined under the entry like any other, so the laid tree's host spelling names nothing.
    layUnder(tree, {
      "other/AGENTS.md": "rule: never\n",
      "other/SKILL.md": skill("other", "Never."),
    });
    expect(
      under({
        path: "~/.gemini/config/skills/pack",
        include_only: [join(tree, "other"), join(tree, "other/AGENTS.md")],
      }),
    ).toEqual({ tags: [], skills: [] });
    // A relative entry from the workspace into the home, a nested item crossing the same way, and one crossing
    // back from the home into the tree, each land where agy's own join lands them.
    expect(under({ path: "home/.gemini/config/skills/pack/team" })).toEqual(read);
    layUnder(tree, {
      "vendor/AGENTS.md": "rule: the tree's vendor, reached from the home\n",
      "vendor/SKILL.md": skill("vendor-skill", "The tree's vendor, reached from the home."),
      ".agents/rules.json": manifest([
        { path: ".", include_only: ["home/.gemini/config/skills/pack/team/AGENTS.md"] },
        { path: "~/.gemini/config/skills/pack", include_only: ["../../../../../vendor/AGENTS.md"] },
      ]),
      ".agents/skills.json": manifest([
        { path: ".", include_only: ["home/.gemini/config/skills/pack/team/demo"] },
        { path: "~/.gemini/config/skills/pack", include_only: ["../../../../../vendor"] },
      ]),
    });
    expect(tagsOf(placement).tags).toEqual([...read.tags, join(claimed, "vendor/AGENTS.md")]);
    expect([...skillsOf(placement).keys()].sort()).toEqual(["demo", "vendor-skill"]);
    // The personal manifest naming the folder under the home puts its file with the workspace, by the spelling
    // agy gives it, and not nowhere, whatever separators the claim carries.
    layUnder(tree, {
      ".gemini/config.json": JSON.stringify({ personal_customization_dir: "people" }),
      "people/.agents/rules.json": manifest([{ path: "~/.gemini/config/skills/pack/team" }]),
      ".agents/rules.json": manifest([]),
    });
    expect(tagsOf(placement).tags).toEqual(read.tags);
    for (const spelled of [`${claimed}/`, `${dirname(claimed)}//project`]) {
      expect(tagsOf({ ...placement, workspace: spelled }).tags, spelled).toEqual(read.tags);
    }
    // The home's own rule file, listed under the one tag, is no manifest file too.
    layUnder(home, { ".gemini/AGENTS.md": "rule: the home's own file\n" });
    layUnder(tree, {
      ".agents/rules.json": manifest([{ path: "~/.gemini/AGENTS.md" }]),
      ".agents/skills.json": manifest([]),
    });
    expect(tagsOf(placement).tags).toEqual(["user_global", ...read.tags]);
    // A relative entry or item leaving the claim and landing on the laid tree's host spelling names nothing
    // (the personal manifest's team file stays).
    for (const entries of [
      [{ path: "../laid/vendor" }],
      [{ path: ".", include_only: ["../laid/vendor/AGENTS.md", "../laid/vendor"] }],
    ]) {
      layUnder(tree, {
        ".agents/rules.json": manifest(entries),
        ".agents/skills.json": manifest(entries),
      });
      expect(tagsOf(placement).tags, JSON.stringify(entries)).toEqual([
        "user_global",
        ...read.tags,
      ]);
      expect(skillsOf(placement).size, JSON.stringify(entries)).toBe(0);
    }
    // The home laid apart under the claim stands among the claim's own names, as the fenced view shows it, so a
    // slash-free `include_only` item selects it and a listing of the claim itself finds it.
    layUnder(home, { "SKILL.md": skill("home-skill", "The home folder as one skill.") });
    layUnder(tree, {
      ".agents/rules.json": manifest([]),
      ".agents/skills.json": manifest([{ path: ".", include_only: ["home"] }]),
    });
    expect([...skillsOf(placement).keys()]).toEqual(["home-skill"]);
    layUnder(tree, { ".agents/skills.json": manifest([{ path: "." }]) });
    expect([...skillsOf(placement).keys()].sort()).toEqual(["home-skill", "other", "vendor-skill"]);
  });
});

// A personal manifest naming a file the workspace holds hands it to the workspace, the deeper holder; a personal
// folder at a standard location shares that location's files, each read once.
test("the deepest holder takes a personal manifest's file, and a personal folder at the .agents folder lists its shared file once", async () => {
  await withScratch((dir) => {
    const repo = join(dir, "repo");
    const home = join(dir, "home");
    const work = join(repo, "work");
    layUnder(repo, {
      ".git/HEAD": "ref: refs/heads/main\n",
      ".gemini/config.json": JSON.stringify({ personal_customization_dir: "people" }),
      "people/.agents/AGENTS.md": "rule: the personal folder's dot file\n",
      "people/.agents/rules.json": manifest([{ path: "work/vendor" }]),
      "work/vendor/AGENTS.md": "rule: the workspace's vendor, named by the personal manifest\n",
    });
    const placement: Placement = { home, userHome: home, workspace: work, tree: work };
    expect(tagsOf(placement).tags).toEqual([
      join(work, "vendor/AGENTS.md"),
      join(repo, "people/.agents/AGENTS.md"),
    ]);

    const ws = join(dir, "ws");
    layUnder(ws, {
      ".git/HEAD": "ref: refs/heads/main\n",
      ".gemini/config.json": JSON.stringify({ personal_customization_dir: ".agents" }),
      ".agents/AGENTS.md": "rule: the .agents file, the personal folder's top file too\n",
    });
    expect(tagsOf({ home, userHome: home, workspace: ws, tree: ws }).tags).toEqual([
      join(ws, ".agents/AGENTS.md"),
    ]);
  });
});

// The fence remakes the claim's top-level entry, so nothing this host holds above the claim is shown (measured on
// 1.6.7: a `.git` above the claim on this host reached no live run): a marker above the claim is no root, a sibling
// under it names nothing, absolute or climbing, and the laid tree's host path names nothing; the claimed spelling
// reads. A claimless workspace under the same marker walks this host's ancestors, which the fence shows as they are.
test("a marker above the claim on this host is no root and a sibling under it names nothing, while a claimless workspace under it reads the sibling", async () => {
  await withScratch((dir) => {
    const repo = join(dir, "repo");
    const tree = join(dir, "laid");
    const home = join(dir, "home");
    const claimed = join(repo, "project");
    layUnder(repo, {
      ".git/HEAD": "ref: refs/heads/main\n",
      "sibling/AGENTS.md": "rule: a sibling under the marked parent\n",
      "sibling/SKILL.md": skill("sibling-skill", "A sibling under the marked parent."),
    });
    layUnder(tree, {
      "vendor/AGENTS.md": "rule: the vendor's top file\n",
      "vendor/SKILL.md": skill("vendor-skill", "The vendor folder as one skill."),
    });
    const under = (placement: Placement, path: string): { tags: string[]; skills: string[] } => {
      layUnder(placement.tree, {
        ".agents/rules.json": manifest([{ path }]),
        ".agents/skills.json": manifest([{ path }]),
      });

      return { tags: tagsOf(placement).tags, skills: [...skillsOf(placement).keys()] };
    };

    const placement: Placement = { home, userHome: home, workspace: claimed, tree };
    const nothing = { tags: [], skills: [] };
    expect(under(placement, join(claimed, "vendor"))).toEqual({
      tags: [join(claimed, "vendor/AGENTS.md")],
      skills: ["vendor-skill"],
    });
    expect(under(placement, join(repo, "sibling"))).toEqual(nothing);
    expect(under(placement, "../sibling")).toEqual(nothing);
    expect(under(placement, join(tree, "vendor"))).toEqual(nothing);

    const ws = join(repo, "ws");
    mkdirSync(ws, { recursive: true });
    const claimless: Placement = { home, userHome: home, workspace: ws, tree: ws };
    const sibling = { tags: [join(repo, "sibling/AGENTS.md")], skills: ["sibling-skill"] };
    expect(under(claimless, join(repo, "sibling"))).toEqual(sibling);
    expect(under(claimless, "../sibling")).toEqual(sibling);
  });
});

// A listing of agy's tells a linked entry from a regular one by its own name, whatever links the way to it passes
// through: a rule folder reached through a linked directory omits the same linked file as the real one, a package
// reached so still lists its first version beside a `stable` link to a directory, and a link to a device, which the
// placement never lays, is no rule file, where a link to a regular file is one.
test("a rule folder, a package and a device link read the same through a linked directory as through the real one", async () => {
  await withScratch((dir) => {
    const ws = join(dir, "ws");
    const home = join(dir, "home");
    layUnder(ws, {
      "one.md": ALWAYS("rule: the link's target"),
      "real/rules/own.md": ALWAYS("rule: the folder's own file"),
      "real/pkg/1.0.0/SKILL.md": skill("first", "The first version."),
      "real/pkg/2.0.0/SKILL.md": skill("second", "The second version."),
      "real.md": "rule: a regular file behind a link\n",
    });
    symlinkSync("../../one.md", join(ws, "real/rules/also.md"));
    symlinkSync("2.0.0", join(ws, "real/pkg/stable"));
    symlinkSync("real", join(ws, "alias"));
    symlinkSync("/dev/null", join(ws, "AGENTS.md"));
    symlinkSync("real.md", join(ws, "GEMINI.md"));
    // The home's own files are regular files and directories alone too, as the placement lays them.
    mkdirSync(join(home, ".gemini"), { recursive: true });
    symlinkSync("/dev/null", join(home, ".gemini", "AGENTS.md"));
    const placement: Placement = { home, userHome: home, workspace: ws, tree: ws };
    const through = (folder: string): { tags: string[]; skills: string[] } => {
      layUnder(ws, {
        ".agents/rules.json": manifest([{ path: `${folder}/rules` }]),
        ".agents/skills.json": manifest([{ path: folder, include_only: ["pkg"] }]),
      });

      return { tags: tagsOf(placement).tags, skills: [...skillsOf(placement).keys()] };
    };

    expect(through("real")).toEqual({
      tags: [join(ws, "GEMINI.md"), join(ws, "real/rules/own.md")],
      skills: ["first"],
    });
    expect(through("alias")).toEqual({
      tags: [join(ws, "GEMINI.md"), join(ws, "alias/rules/own.md")],
      skills: ["first"],
    });
    expect(skillsOf(placement).get("first")?.path).toBe(join(ws, "alias/pkg/1.0.0/SKILL.md"));
  });
});

// A manifest's names hide an entry's children before anything is asked of them, so an excluded link into a folder
// this process cannot search stands in the way of nothing, for a rule folder's files and for a skill folder's
// census alike; kept, the same link refuses where it is asked about. A root searches a mode-000 folder, so that
// half is judged where the search is refused.
test("an excluded child of a rule folder or a skill folder is never asked about, so a link into a folder this process cannot search hides nothing else; kept, it refuses", async () => {
  await withScratch((dir) => {
    const ws = join(dir, "ws");
    const home = join(dir, "home");
    layUnder(ws, {
      "rules/good.md": ALWAYS("rule: the kept file"),
      "skills/good/SKILL.md": skill("good", "The kept skill."),
      "pkg/1.0.0/SKILL.md": skill("first", "The first version."),
      "pkg/2.0.0/SKILL.md": skill("second", "The second version."),
      "pkg2/1.0.0/SKILL.md": skill("p2-first", "The other package's first version."),
      "pkg2/2.0.0/SKILL.md": skill("p2-second", "The other package's second version."),
      "sealed/private.md": ALWAYS("rule: never"),
      "sealed/private/SKILL.md": skill("private", "Never."),
    });
    symlinkSync("../sealed/private.md", join(ws, "rules", "private.md"));
    symlinkSync("../sealed/private", join(ws, "skills", "private"));
    symlinkSync("../sealed/private", join(ws, "pkg", "private"));
    symlinkSync("../sealed/private", join(ws, "pkg", "stable"));
    symlinkSync("2.0.0", join(ws, "pkg2", "stable"));
    const placement: Placement = { home, userHome: home, workspace: ws, tree: ws };
    // The package's version census, at the entry and again at the named package, passes the hidden names over
    // too, a hidden `stable` channel never looked up: the highest version stands, where the same link kept selects
    // the first version by name.
    const under = (exclude: string[]): { tags: string[]; skills: string[] } => {
      layUnder(ws, {
        ".agents/rules.json": manifest([{ path: "rules", exclude }]),
        ".agents/skills.json": manifest([
          { path: "skills", exclude },
          { path: "pkg", exclude },
          { path: "pkg2", exclude },
        ]),
      });

      return { tags: tagsOf(placement).tags, skills: [...skillsOf(placement).keys()] };
    };
    const sealed = join(ws, "sealed");
    chmodSync(sealed, 0o000);
    try {
      let denied = false;
      try {
        statSync(join(sealed, "private.md"));
      } catch {
        denied = true;
      }
      expect(under(["private", "stable"])).toEqual({
        tags: [join(ws, "rules/good.md")],
        skills: ["second", "p2-second", "good"],
      });
      layUnder(ws, { ".agents/skills.json": manifest([{ path: "pkg2", exclude: ["private"] }]) });
      expect([...skillsOf(placement).keys()]).toEqual(["p2-first"]);
      if (denied) {
        expect(() => under([])).toThrow(expect.objectContaining({ code: "EACCES" }));
      } else {
        console.log(
          "the kept half of the sealed-link test is not judged: this user searches a mode-000 folder",
        );
      }
    } finally {
      chmodSync(sealed, 0o755);
    }
  });
});

// A fenced run remakes a claimed workspace's top-level entry, so a personal folder climbing out of the claim lands
// where nothing stands (measured on 1.6.7 for a marker above the claim); a claimless workspace under the same
// sibling reads it, this host standing as it is.
test("a personal folder climbing out of a claimed workspace reads nothing, where a claimless workspace reads the sibling", async () => {
  await withScratch((dir) => {
    const project = join(dir, "project");
    const home = join(dir, "home");
    const tree = join(dir, "laid");
    const config = {
      ".gemini/config.json": JSON.stringify({ personal_customization_dir: "../sibling" }),
    };
    layUnder(project, {
      "sibling/AGENTS.md": "rule: the sibling, beside the claim on this host\n",
      "work/AGENTS.md": "rule: the claimless workspace\n",
      ...Object.fromEntries(Object.entries(config).map(([path, text]) => [`work/${path}`, text])),
    });
    layUnder(tree, { "AGENTS.md": "rule: the laid tree\n", ...config });
    const claimed: Placement = { home, userHome: home, workspace: join(project, "work"), tree };
    const claimless: Placement = {
      home,
      userHome: home,
      workspace: join(project, "work"),
      tree: join(project, "work"),
    };

    expect(tagsOf(claimed).tags).toEqual([join(project, "work", "AGENTS.md")]);
    expect(tagsOf(claimless).tags).toEqual([
      join(project, "work", "AGENTS.md"),
      join(project, "sibling", "AGENTS.md"),
    ]);
  });
});

// A claimless workspace is this host's as it stands: spelled through a linked ancestor, the repository above it is
// still found, and named as the workspace spells it.
test("a claimless workspace spelled through a linked ancestor still finds the repository above it", async () => {
  await withScratch((dir) => {
    const home = join(dir, "home");
    layUnder(join(dir, "real"), {
      ".git/HEAD": "ref: refs/heads/main\n",
      "AGENTS.md": "rule: the root above, through the link\n",
      "work/AGENTS.md": "rule: the workspace\n",
    });
    symlinkSync("real", join(dir, "alias"));
    const workspace = join(dir, "alias", "work");
    const placement: Placement = { home, userHome: home, workspace, tree: workspace };

    expect(tagsOf(placement).tags).toEqual([
      join(dir, "alias", "AGENTS.md"),
      join(workspace, "AGENTS.md"),
    ]);
  });
});

// A home laid apart that is itself a link under the claim is read at its real directory, never followed into the
// laid tree, which may hold the same path.
test("a home apart that is a link under the claim reads its own files, not the laid tree's at the link's target", async () => {
  await withScratch((dir) => {
    const work = join(dir, "work");
    const tree = join(dir, "tree");
    const home = join(work, "home");
    layUnder(work, { "real/vendor/AGENTS.md": "rule: the home's own vendor\n" });
    layUnder(tree, {
      "real/vendor/AGENTS.md": "rule: the tree's vendor, never\n",
      ".agents/rules.json": manifest([{ path: "~/vendor" }]),
    });
    symlinkSync("real", home);
    const placement: Placement = { home, userHome: home, workspace: work, tree };

    expect(tagsOf(placement).tags).toEqual([join(home, "vendor/AGENTS.md")]);
    expect(rulesBlock(placement)).toContain("rule: the home's own vendor");
  });
});

// The home's files keep their own paths whatever the claim: a home that is the laid tree itself is still named as
// the home, never rebased onto the claimed workspace (the placement contract).
test("a home that is the laid tree names its rule folder's files and its skills by the home's own path, not the claimed workspace's", async () => {
  await withScratch((dir) => {
    const home = join(dir, "laid");
    const claimed = "/project/alpha";
    layUnder(home, {
      ".gemini/config/rules/h.md": ALWAYS("rule: the home's folder"),
      ".gemini/skills/demo/SKILL.md": skill("demo", "The home's skill."),
      "AGENTS.md": "rule: the tree's top file, claimed\n",
    });
    const placement: Placement = { home, userHome: home, workspace: claimed, tree: home };

    expect(tagsOf(placement).tags).toEqual([
      join(claimed, "AGENTS.md"),
      join(home, ".gemini/config/rules/h.md"),
    ]);
    expect(skillsOf(placement).get("demo")?.path).toBe(join(home, ".gemini/skills/demo/SKILL.md"));
  });
});

// The derive reads a laid tree standing for the claimed workspace; agy, running in that workspace, names a skill
// folder entry at the workspace itself by the workspace's own path and folder name.
test("a skill folder entry at the workspace itself is named by the claimed workspace, its fallback name and the entry's names by the claimed basename, never the laid tree's", async () => {
  await withScratch((dir) => {
    const tree = join(dir, "laid");
    const home = join(dir, "home");
    const claimed = "/project/alpha";
    layUnder(tree, {
      ".agents/skills.json": manifest([{ path: "." }]),
      "SKILL.md": "---\ndescription: The workspace itself.\n---\nBody.\n",
      "AGENTS.md": "rule: the laid tree's top file\n",
    });
    const placement: Placement = { home, userHome: home, workspace: claimed, tree };

    expect([...skillsOf(placement).entries()]).toEqual([
      ["alpha", { description: "The workspace itself.", path: join(claimed, "SKILL.md") }],
    ]);
    // The tree spelled with a trailing separator names the same files, the claim's spelling kept; a claim spelled
    // with one puts a single separator before the file, as agy spells its paths; a personal folder naming the
    // workspace itself is the workspace, counted once.
    layUnder(tree, {
      ".gemini/config.json": JSON.stringify({ personal_customization_dir: "." }),
    });
    const slashed: Placement = { ...placement, tree: `${tree}/` };
    expect(skillsOf(slashed)).toEqual(skillsOf(placement));
    expect(tagsOf(slashed).tags).toEqual([join(claimed, "AGENTS.md")]);
    expect(tagsOf(placement).tags).toEqual([join(claimed, "AGENTS.md")]);
    const claimSlashed: Placement = { ...placement, workspace: `${claimed}/` };
    expect(skillsOf(claimSlashed).get("alpha")?.path).toBe(`${claimed}/SKILL.md`);
    expect(tagsOf(claimSlashed).tags).toEqual([`${claimed}/AGENTS.md`]);
    // A claim ending in a dot segment still names the folder `alpha`, the path keeping the claim's spelling.
    const claimDotted: Placement = { ...placement, workspace: `${claimed}/.` };
    expect(skillsOf(claimDotted).get("alpha")?.path).toBe(`${claimed}/./SKILL.md`);
    layUnder(tree, { ".agents/skills.json": manifest([{ path: ".", include_only: ["alpha"] }]) });
    expect(skillsOf(claimDotted).has("alpha")).toBe(true);

    layUnder(tree, { ".agents/skills.json": manifest([{ path: ".", include_only: ["alpha"] }]) });
    expect(skillsOf(placement).has("alpha")).toBe(true);
    layUnder(tree, { ".agents/skills.json": manifest([{ path: ".", include_only: ["laid"] }]) });
    expect(skillsOf(placement).size).toBe(0);
  });
});
