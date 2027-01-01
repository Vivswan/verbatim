// What the derived request would get wrong silently: a skills listing or an AGENTS.md text that does not follow
// the placement's files the way Codex reads them.

// Measured on the binary with HOME and CODEX_HOME apart: the `.agents/skills` host root is HOME's, and a skill
// under CODEX_HOME's `.agents/skills` is never listed; the one-home placement scanned exactly that directory.

import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Placement } from "../../../../src/harnesses/contract/records/records.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { PROFILE } from "../harness/fixtures.ts";
import {
  FRESH_THREAD,
  fresh,
  inputOf,
  metadataOf,
  PLACEMENT,
  RECORDED,
  requestFor,
  SKILLS_INTRO,
  texts,
  withPlacement,
} from "./helpers.ts";

setDefaultTimeout(STORE_CAP);

// Measured on the binary with HOME and CODEX_HOME apart: the `.agents/skills` host root is HOME's, and a skill
// under CODEX_HOME's `.agents/skills` is never listed; the one-home placement scanned exactly that directory.
test("a real placement: the `.agents/skills` root and its skill come from the user home, not the harness home's decoy; the home's own skills, AGENTS.md, and installation id from the harness home", async () => {
  await withPlacement(
    {
      "user-home/.agents/skills/tide/SKILL.md": "---\nname: tide\ndescription: Turns.\n---\n",
      "home/.agents/skills/decoy/SKILL.md": "---\nname: decoy\ndescription: Never listed.\n---\n",
      "home/skills/mine/SKILL.md": "---\nname: mine\ndescription: A user skill.\n---\n",
      "home/skills/.system/skill-creator/SKILL.md":
        "---\nname: skill-creator\ndescription: Create a skill.\n---\n",
      "home/AGENTS.md": "# Home\n\nBe brief.\n",
      "home/installation_id": "00000000-0000-4000-8000-0000000000bb",
      "user-home/AGENTS.md": "# Never read\n",
      "workspace/.agents/skills/greet/SKILL.md": "---\nname: greet\ndescription: Greets.\n---\n",
    },
    async (placement) => {
      const request = await requestFor(
        fresh(),
        PROFILE,
        { type: "user", text: "Hi." },
        placement,
        {},
      );
      const [, developer, user] = inputOf(request);

      expect(texts(developer)[0]).toBe(
        [
          "<skills_instructions>",
          "## Skills",
          SKILLS_INTRO,
          "### Skill roots",
          `- \`r0\` = \`${placement.home}/skills\``,
          `- \`r1\` = \`${placement.userHome}/.agents/skills\``,
          `- \`r2\` = \`${placement.home}/skills/.system\``,
          `- \`r3\` = \`${placement.workspace}/.agents/skills\``,
          "### Available skills",
          "- skill-creator: (file: r2/skill-creator/SKILL.md)",
          "- greet: (file: r3/greet/SKILL.md)",
          "- mine: (file: r0/mine/SKILL.md)",
          "- tide: (file: r1/tide/SKILL.md)",
          "</skills_instructions>",
        ].join("\n"),
      );
      expect(texts(developer)[0]).not.toContain("decoy");
      expect(texts(user)[0]).toBe(
        "# AGENTS.md instructions\n\n<INSTRUCTIONS>\n# Home\n\nBe brief.\n</INSTRUCTIONS>",
      );
      expect(metadataOf(request)).toMatchObject({
        "x-codex-installation-id": "00000000-0000-4000-8000-0000000000bb",
      });
    },
  );
});

test("the placement's files decide the listing (roots in Codex's order, entries by rank, a hidden skill left out), the AGENTS.md text (the home's trimmed before the project-doc marker), and the installation id", async () => {
  await withPlacement(
    {
      "home/AGENTS.md": "# Home\n\nBe brief.\n",
      "home/installation_id": "00000000-0000-4000-8000-0000000000aa",
      "home/skills/mine/SKILL.md": "---\nname: mine\ndescription: A user skill.\n---\n",
      "home/skills/.system/skill-creator/SKILL.md":
        "---\nname: skill-creator\ndescription: Create a skill.\n---\n",
      "home/skills/.system/review-agent/SKILL.md":
        "---\nname: review-agent\ndescription: Review a change.\n---\n",
      "home/skills/.system/review-agent/agents/openai.yaml":
        "policy:\n  allow_implicit_invocation: false\n",
      "workspace/AGENTS.md": "# Project\n\nAnswer in one line.\n",
      "workspace/.agents/skills/greet/SKILL.md": "---\nname: greet\ndescription: Greets.\n---\n",
      "workspace/.agents/skills/zz-dir/SKILL.md":
        "---\ndescription:   Named   by  its directory.\n---\n",
    },
    async (placement) => {
      const request = await requestFor(
        fresh(),
        PROFILE,
        { type: "user", text: "Hi." },
        placement,
        {},
      );
      const [, developer, user] = inputOf(request);

      expect(texts(developer)[0]).toBe(
        [
          "<skills_instructions>",
          "## Skills",
          SKILLS_INTRO,
          "### Skill roots",
          `- \`r0\` = \`${placement.home}/skills\``,
          `- \`r1\` = \`${placement.home}/skills/.system\``,
          `- \`r2\` = \`${placement.workspace}/.agents/skills\``,
          "### Available skills",
          "- skill-creator: (file: r1/skill-creator/SKILL.md)",
          "- greet: (file: r2/greet/SKILL.md)",
          "- zz-dir: (file: r2/zz-dir/SKILL.md)",
          "- mine: (file: r0/mine/SKILL.md)",
          "</skills_instructions>",
        ].join("\n"),
      );
      expect(texts(user)[0]).toBe(
        `# AGENTS.md instructions for ${placement.workspace}\n\n<INSTRUCTIONS>\n# Home\n\nBe brief.\n\n--- project-doc ---\n\n# Project\n\nAnswer in one line.\n\n</INSTRUCTIONS>`,
      );
      expect(texts(user)[1]?.startsWith("<environment_context>")).toBe(true);
      expect(metadataOf(request)).toMatchObject({
        "x-codex-installation-id": "00000000-0000-4000-8000-0000000000aa",
        "x-codex-window-id": `${FRESH_THREAD}:0`,
      });
      // Every item names what it renders: the base and the two injected items their kinds, each block its own,
      // the turn item the turn.
      expect(request.messages?.map((message) => message.origin)).toEqual([
        { from: "injected", kind: "base_instructions" },
        { from: "injected", kind: "skills_instructions, permissions_instructions" },
        { from: "injected", kind: "agents_md, environment_context" },
        { from: "turn" },
      ]);
      expect(
        request.messages?.[2]?.parts.map((part) =>
          part.type === "text" ? part.origin : part.type,
        ),
      ).toEqual([
        { from: "injected", kind: "agents_md" },
        { from: "injected", kind: "environment_context" },
      ]);
    },
  );
});

test("a SKILL.md is a skill as Codex's parser accepts it and where its walk finds it: no frontmatter or description is no skill, a `: ` scalar is repaired, a long name is refused, the walk reaches the sixth level and skips hidden ones", async () => {
  await withPlacement(
    {
      "workspace/.agents/skills/bare/SKILL.md": "# No frontmatter\n\nJust prose.\n",
      "workspace/.agents/skills/mute/SKILL.md": "---\nname: mute\n---\n",
      "workspace/.agents/skills/blank/SKILL.md": "---\nname: blank\ndescription:\n---\n",
      "workspace/.agents/skills/aws/SKILL.md":
        "---\nname: aws\ndescription: Build for AWS: ECS # the deploy path\n---\n",
      "workspace/.agents/skills/long/SKILL.md": `---\nname: ${"n".repeat(65)}\ndescription: Too long a name.\n---\n`,
      "workspace/.agents/skills/wide/SKILL.md": `---\nname: ${"\u{1F600}".repeat(33)}\ndescription: Sixty-six code units, thirty-three characters.\n---\n`,
      "workspace/.agents/skills/meta/SKILL.md":
        "---\nname: meta\ndescription: Listed.\nmetadata:\n  short-description: Short.\n---\n",
      "workspace/.agents/skills/scalar-meta/SKILL.md":
        "---\nname: scalar-meta\ndescription: Refused.\nmetadata: invalid\n---\n",
      "workspace/.agents/skills/null-meta/SKILL.md":
        "---\nname: null-meta\ndescription: Refused.\nmetadata:\n---\n",
      "workspace/.agents/skills/bools/SKILL.md":
        "---\nname: bools\ndescription: true\nmetadata:\n  short-description: 42\n---\n",
      "workspace/.agents/skills/plain/SKILL.md": "---\nname: plain\ndescription: Listed.\n---\n",
      // Codex reads a plain scalar's own text where YAML 1.2 would coerce it: 007 stays 007 (not 7) and 0x10 stays
      // 0x10 (not 16); a quoted scalar is its value.
      "workspace/.agents/skills/oo7/SKILL.md": "---\nname: 007\ndescription: 1.50\n---\n",
      "workspace/.agents/skills/hex/SKILL.md": "---\nname: 0x10\ndescription: true\n---\n",
      "workspace/.agents/skills/quoted/SKILL.md": '---\nname: "007"\ndescription: "yes"\n---\n',
      // An alias is followed to its anchor; one to no anchor, under any key, fails Codex's deserializer, so the
      // skill is refused.
      "workspace/.agents/skills/aliased/SKILL.md":
        "---\nname: &label aliased\ndescription: *label\n---\n",
      "workspace/.agents/skills/dangling/SKILL.md":
        "---\nname: *missing\ndescription: Refused.\n---\n",
      "workspace/.agents/skills/stray/SKILL.md":
        "---\nname: stray\ndescription: Refused too.\nextra: *missing\n---\n",
      // The walk: a SKILL.md at any level to the sixth below the root counts, named by its directory when the
      // frontmatter names none; the seventh level and a hidden directory are not entered.
      "workspace/.agents/skills/team/review/SKILL.md": "---\ndescription: Two levels down.\n---\n",
      "workspace/.agents/skills/a/b/c/d/e/f/SKILL.md": "---\ndescription: Six levels down.\n---\n",
      "workspace/.agents/skills/a/b/c/d/e/f/g/SKILL.md":
        "---\ndescription: Seven levels down.\n---\n",
      "workspace/.agents/skills/.disabled/SKILL.md":
        "---\nname: disabled\ndescription: Hidden.\n---\n",
      // Measured against the binary: a malformed interface file hides nothing; a SKILL.md directory is no skill.
      "workspace/.agents/skills/broken/SKILL.md":
        "---\nname: broken\ndescription: A malformed interface file.\n---\n",
      "workspace/.agents/skills/broken/agents/openai.yaml": "policy: [\n",
      "workspace/.agents/skills/dirskill/SKILL.md/keep": "",
    },
    async (placement) => {
      const [, developer] = inputOf(
        await requestFor(fresh(), PROFILE, { type: "user", text: "Hi." }, placement, {}),
      );
      const listed = texts(developer)[0]
        ?.split("\n")
        .filter((line) => line.startsWith("- ") && line.includes("(file: "));

      // The system root's entry first, then the project root's by name in byte order (the emoji name last), two
      // of one name by path.
      expect(listed).toEqual([
        "- skill-creator: (file: r0/skill-creator/SKILL.md)",
        "- 007: (file: r1/oo7/SKILL.md)",
        "- 007: (file: r1/quoted/SKILL.md)",
        "- 0x10: (file: r1/hex/SKILL.md)",
        "- aliased: (file: r1/aliased/SKILL.md)",
        "- aws: (file: r1/aws/SKILL.md)",
        "- bools: (file: r1/bools/SKILL.md)",
        "- broken: (file: r1/broken/SKILL.md)",
        "- f: (file: r1/a/b/c/d/e/f/SKILL.md)",
        "- meta: (file: r1/meta/SKILL.md)",
        "- plain: (file: r1/plain/SKILL.md)",
        "- review: (file: r1/team/review/SKILL.md)",
        `- ${"\u{1F600}".repeat(33)}: (file: r1/wide/SKILL.md)`,
      ]);
    },
  );
});

/** The text between the INSTRUCTIONS tags of a fresh thread's AGENTS.md block at a placement. */
async function instructionsAt(placement: Placement): Promise<string> {
  const [, , user] = inputOf(
    await requestFor(fresh(), PROFILE, { type: "user", text: "Hi." }, placement, {}),
  );
  const block = texts(user)[0] ?? "";
  const open = "<INSTRUCTIONS>\n";

  return block.slice(block.indexOf(open) + open.length, block.lastIndexOf("\n</INSTRUCTIONS>"));
}

test("the home's AGENTS.override.md is read before its AGENTS.md, a blank override passed over, and the home's text alone heads the block with no directory", async () => {
  const block = (files: Readonly<Record<string, string>>) =>
    withPlacement(files, async (placement) => {
      const request = await requestFor(
        fresh(),
        PROFILE,
        { type: "user", text: "Hi." },
        placement,
        {},
      );
      const [, , user] = inputOf(request);

      return texts(user)[0];
    });

  expect(
    await block({ "home/AGENTS.override.md": "# Over\n", "home/AGENTS.md": "# Plain\n" }),
  ).toBe("# AGENTS.md instructions\n\n<INSTRUCTIONS>\n# Over\n</INSTRUCTIONS>");
  expect(await block({ "home/AGENTS.override.md": " \n", "home/AGENTS.md": "# Plain\n" })).toBe(
    "# AGENTS.md instructions\n\n<INSTRUCTIONS>\n# Plain\n</INSTRUCTIONS>",
  );
});

test("a project document is the first candidate that is a regular file: a directory named AGENTS.override.md falls through to AGENTS.md, and an override beside a directory named AGENTS.md is read", async () => {
  await withPlacement(
    { "workspace/AGENTS.override.md/keep": "", "workspace/AGENTS.md": "# Fallback\n" },
    async (placement) => expect(await instructionsAt(placement)).toBe("# Fallback\n"),
  );
  await withPlacement(
    { "workspace/AGENTS.override.md": "# Override\n", "workspace/AGENTS.md/keep": "" },
    async (placement) => expect(await instructionsAt(placement)).toBe("# Override\n"),
  );
});

test("the project documents share Codex's 32768-byte budget: a document of that size goes whole, one byte more is cut at the byte (a split character reads as U+FFFD), and a later document is skipped once the first spent it", async () => {
  await withPlacement({ "workspace/AGENTS.md": "a".repeat(32_768) }, async (placement) => {
    expect(await instructionsAt(placement)).toBe("a".repeat(32_768));
  });
  await withPlacement({ "workspace/AGENTS.md": `${"a".repeat(32_767)}bc` }, async (placement) => {
    expect(await instructionsAt(placement)).toBe(`${"a".repeat(32_767)}b`);
  });
  // The cut falls inside a two-byte character: Codex's lossy decode reads the first byte as U+FFFD.
  await withPlacement(
    { "workspace/AGENTS.md": `${"a".repeat(32_767)}\u00e9` },
    async (placement) => {
      expect(await instructionsAt(placement)).toBe(`${"a".repeat(32_767)}\uFFFD`);
    },
  );
  await withPlacement(
    {
      "workspace/.git/HEAD": "ref: refs/heads/main\n",
      "workspace/AGENTS.md": "r".repeat(32_768),
      "workspace/sub/AGENTS.md": "# Sub\n",
    },
    async (placement) => {
      const sub = {
        ...placement,
        workspace: join(placement.workspace, "sub"),
        tree: join(placement.tree, "sub"),
      };

      expect(await instructionsAt(sub)).toBe("r".repeat(32_768));
    },
  );
});

test("AGENTS.override.md outranks AGENTS.md, and a project root marked by .git adds the documents from the root down to the workspace, no marker before the first", async () => {
  await withPlacement(
    {
      "workspace/.git/HEAD": "ref: refs/heads/main\n",
      "workspace/AGENTS.override.md": "# Override\n",
      "workspace/AGENTS.md": "# Shadowed\n",
      "workspace/sub/AGENTS.md": "# Sub\n",
    },
    async (placement) => {
      const sub = {
        ...placement,
        workspace: join(placement.workspace, "sub"),
        tree: join(placement.tree, "sub"),
      };
      const [, , user] = inputOf(
        await requestFor(fresh(), PROFILE, { type: "user", text: "Hi." }, sub, {}),
      );

      expect(texts(user)[0]).toBe(
        `# AGENTS.md instructions for ${sub.workspace}\n\n<INSTRUCTIONS>\n# Override\n\n\n# Sub\n\n</INSTRUCTIONS>`,
      );
    },
  );
});

// The repository skill root and the project document are read under the tree and named where the harness has them,
// at the claim a live run shows the tree at; nothing in the request names the tree's own path.
test("a repository skill root and the project document are read under the tree and named under the workspace the session claims", async () => {
  await withPlacement(
    {
      "workspace/.agents/skills/greet/SKILL.md": "---\nname: greet\ndescription: Greets.\n---\n",
      "workspace/AGENTS.md": "# Project\n\nBe brief.\n",
    },
    async (placement) => {
      const claimed = { ...placement, workspace: "/home/example/project" };

      const request = await requestFor(
        fresh(),
        PROFILE,
        { type: "user", text: "Hi." },
        claimed,
        {},
      );
      const all = JSON.stringify(inputOf(request));

      expect(all).toContain("/home/example/project/.agents/skills");
      expect(all).toContain("Be brief.");
      expect(all).not.toContain(placement.tree);
    },
  );
});

// The skills listing through the derive, as the fence lays the roots and the skills: a root read at its target
// and named as the harness sees it inside the fence, a link out of a laid tree reaching a copy, the exemplar's
// lines cut marked and read filled, and a root the walk cannot read listing nothing.

// The fence lays what a link out of a root's laid tree reaches as a copy at the link's place: a nameless skill
// reached so is named by the link's own directory and listed under each root that reaches it, and a SKILL.md
// that is a file link out of the tree is a regular file there, so a skill; a file link kept inside the tree is no
// skill, as Codex follows no file link.
test("a skill reached from two roots through links out of their trees is listed under each by the link's name; a SKILL.md linked from outside the tree is a skill, one linked inside it none", async () => {
  await withPlacement(
    {
      "shared/deploy/SKILL.md": "---\ndescription: Shared.\n---\n",
      "shared/apart/SKILL.md": "---\ndescription: Reached by a file symlink alone.\n---\n",
      "workspace/.agents/skills/own/SKILL.md": "---\nname: own\ndescription: Own.\n---\n",
    },
    async (placement) => {
      const shared = join(dirname(placement.home), "shared", "deploy");
      mkdirSync(join(placement.home, "skills"));
      symlinkSync(shared, join(placement.home, "skills", "shortcut"));
      symlinkSync(shared, join(placement.workspace, ".agents", "skills", "twin"));
      mkdirSync(join(placement.workspace, ".agents", "skills", "filelink"));
      symlinkSync(
        join(dirname(shared), "apart", "SKILL.md"),
        join(placement.workspace, ".agents", "skills", "filelink", "SKILL.md"),
      );
      mkdirSync(join(placement.workspace, ".agents", "skills", "inlink"));
      symlinkSync(
        "../own/SKILL.md",
        join(placement.workspace, ".agents", "skills", "inlink", "SKILL.md"),
      );
      const [, developer] = inputOf(
        await requestFor(fresh(), PROFILE, { type: "user", text: "Hi." }, placement, {}),
      );
      const lines = texts(developer)[0]?.split("\n") ?? [];

      expect(lines.filter((line) => line.startsWith("- `r"))).toEqual([
        `- \`r0\` = \`${placement.home}/skills\``,
        `- \`r1\` = \`${placement.home}/skills/.system\``,
        `- \`r2\` = \`${placement.workspace}/.agents/skills\``,
      ]);
      expect(lines.filter((line) => line.startsWith("- ") && line.includes("(file: "))).toEqual([
        "- skill-creator: (file: r1/skill-creator/SKILL.md)",
        "- filelink: (file: r2/filelink/SKILL.md)",
        "- own: (file: r2/own/SKILL.md)",
        "- twin: (file: r2/twin/SKILL.md)",
        "- shortcut: (file: r0/shortcut/SKILL.md)",
      ]);
    },
  );
});

// Inside the fence a tree that is the user home shows its `.agents/skills` twice, at the workspace and at the home,
// and Codex lists two roots with the skill under each; a derive that told the roots apart by host directory
// listed one. A skill the root reaches through a link into the tree is the tree's own file at the workspace and a
// copy at the home, two files again; a derive that told skills apart by host path listed one.
test("a tree that is the user home lists its .agents/skills as the home's root and as the workspace's, each skill under each, one reached through a link into the tree included", async () => {
  await withPlacement(
    {
      "user-home/.agents/skills/greet/SKILL.md": "---\nname: greet\ndescription: Greets.\n---\n",
      "user-home/shared/team/SKILL.md": "---\nname: team\ndescription: Shared.\n---\n",
    },
    async (placement) => {
      symlinkSync("../../shared/team", join(placement.userHome, ".agents", "skills", "team"));
      const treeIsHome = {
        ...placement,
        tree: placement.userHome,
        workspace: "/home/example/project",
      };

      const request = await requestFor(
        fresh(),
        PROFILE,
        { type: "user", text: "Hi." },
        treeIsHome,
        {},
      );
      const block = inputOf(request)
        .flatMap((item) => (item.role === "developer" ? texts(item) : []))
        .join("\n");

      expect(block).toContain(`= \`${placement.userHome}/.agents/skills\``);
      expect(block).toContain("= `/home/example/project/.agents/skills`");
      expect(block.match(/^- greet: /gm)).toHaveLength(2);
      expect(block.match(/^- team: /gm)).toHaveLength(2);
    },
  );
});

// The skills walk ends where a marker lookup fails otherwise than by absence (ext/skills/src/host_roots.rs: an
// inconclusive nearer marker must not expose a parent repository's skills), while the AGENTS.md walk passes such a
// lookup over (agents_md.rs, FindUpErrorPolicy::Ignore): under a parent marked by `.git/HEAD`, a checkout whose
// `.git` is a regular file lists no parent skill and quotes the parent's document.
test("a marker lookup failing under a file ends the skills walk at that directory while the AGENTS.md walk passes it", async () => {
  await withPlacement(
    {
      "home/config.toml": 'project_root_markers = [".git/HEAD"]\n',
      "workspace/.git/HEAD": "ref: refs/heads/main\n",
      "workspace/AGENTS.md": "# Parent document\n",
      "workspace/.agents/skills/parent-only/SKILL.md":
        "---\nname: parent-only\ndescription: Lists under the parent alone.\n---\n",
      "workspace/checkout/.git": "gitdir: /nowhere\n",
    },
    async (placement) => {
      const checkout = {
        ...placement,
        workspace: join(placement.workspace, "checkout"),
        tree: join(placement.tree, "checkout"),
      };
      const all = JSON.stringify(
        inputOf(await requestFor(fresh(), PROFILE, { type: "user", text: "Hi." }, checkout, {})),
      );

      expect(all).toContain("# Parent document");
      expect(all).not.toContain("parent-only");
    },
  );
});

// A home root the fence lays as a copy keeps its configured path: two configured roots linked to one directory
// outside both are two roots inside the fence, each with the skill, where a derive that named them by their host
// target kept one.
test("two home roots linked to one directory outside them are two roots, named by their configured paths, the skill under each", async () => {
  await withPlacement(
    { "shared/deploy/SKILL.md": "---\nname: deploy\ndescription: Shared.\n---\n" },
    async (placement) => {
      const shared = join(dirname(placement.home), "shared");
      symlinkSync(shared, join(placement.home, "skills"));
      mkdirSync(join(placement.userHome, ".agents"));
      symlinkSync(shared, join(placement.userHome, ".agents", "skills"));

      const request = await requestFor(
        fresh(),
        PROFILE,
        { type: "user", text: "Hi." },
        placement,
        {},
      );
      const block = inputOf(request)
        .flatMap((item) => (item.role === "developer" ? texts(item) : []))
        .join("\n");

      expect(block).toContain(`= \`${placement.home}/skills\``);
      expect(block).toContain(`= \`${placement.userHome}/.agents/skills\``);
      expect(block).not.toContain(shared);
      expect(block.match(/^- deploy: /gm)).toHaveLength(2);
    },
  );
});

// The skills block's lines are cut off the marked exemplar and each read filled: cut filled, a recorded cwd
// spelling an entry line added a skill no root holds; read marked, a home holding a line break failed the root
// line and a home Codex has not run in listed no system skill.
test("a workspace spelling a skills entry line adds no skill, a home spelling a line break keeps the system skill", async () => {
  const marked = JSON.parse(
    JSON.stringify(PROFILE)
      .replaceAll("/home/example/project", "{cwd}")
      .replaceAll("/home/example/.codex", "{home}"),
  ) as Profile;
  const cwd = "/repo/\n- fake: (file: r0/fake/SKILL.md)\n/sub";
  const home = "/home/ex\nample/.codex";

  const request = await requestFor(
    fresh(),
    marked,
    { type: "user", text: "Hi." },
    { ...PLACEMENT, home, workspace: cwd },
    { ...RECORDED, cwd, home },
  );
  const block = inputOf(request)
    .flatMap((item) => (item.role === "developer" ? texts(item) : []))
    .join("\n");

  expect(block).toContain(`- \`r0\` = \`${home}/skills/.system\``);
  expect(block).toContain("- skill-creator: (file: r0/skill-creator/SKILL.md)");
  expect(block).not.toContain("- fake:");
});

// The lines of the marked block are read filled, so a marker standing in the system skill's entry spells its value
// and a home Codex has not run in still lists the skill. The marker is planted (the build marks a model at its
// declared sites alone); the control is the same derivation under a model string that overlaps nothing.
test("a model string equal to the system skill's name lists the skill as the plain model string does", async () => {
  const control = "codex-control-1";
  const planted = JSON.parse(
    JSON.stringify(PROFILE).replaceAll("skill-creator", "{model}"),
  ) as Profile;
  const turn = { type: "user", text: "Hi." } as const;

  const plain = await requestFor(fresh(), PROFILE, turn, PLACEMENT, {
    ...RECORDED,
    model: control,
  });
  const marked = await requestFor(fresh(), planted, turn, PLACEMENT, {
    ...RECORDED,
    model: "skill-creator",
  });

  // The texts alone: each derivation mints its own message ids.
  const plainTexts = JSON.stringify(inputOf(plain).map(texts));
  expect(plainTexts).toContain("- skill-creator: (file: r0/skill-creator/SKILL.md)");
  expect(JSON.stringify(inputOf(marked).map(texts))).toBe(
    plainTexts.replaceAll(control, "skill-creator"),
  );
});

// A placement may spell the tree with a trailing separator; the skill root under it is still the workspace's and
// named under the claim, where the tree read as spelled held nothing and the root kept the host path.
test("a tree spelled with a trailing separator names its skill root under the workspace", async () => {
  await withPlacement(
    { "workspace/.agents/skills/alpha/SKILL.md": "---\nname: alpha\ndescription: A.\n---\n" },
    async (placement) => {
      const claimed = { ...placement, workspace: "/home/example/project" };
      const block = async (tree: string): Promise<string> =>
        texts(
          inputOf(
            await requestFor(
              fresh(),
              PROFILE,
              { type: "user", text: "Hi." },
              { ...claimed, tree },
              {},
            ),
          )[1],
        )[0] ?? "";

      expect(await block(placement.tree)).toContain("= `/home/example/project/.agents/skills`");
      expect(await block(`${placement.tree}/`)).toBe(await block(placement.tree));
    },
  );
});

// Codex canonicalizes a root's path inside the fence (`loader/host.rs`), so a system root that is a link to a
// sibling inside the home's `skills` is named by the sibling, as its skills are.
test("a system root linked to a sibling inside the home's skills is named by the sibling", async () => {
  await withPlacement(
    {
      "home/skills/.hidden-sys/skill-creator/SKILL.md":
        "---\nname: skill-creator\ndescription: Create a skill.\n---\n",
    },
    async (placement) => {
      symlinkSync(
        join(placement.home, "skills", ".hidden-sys"),
        join(placement.home, "skills", ".system"),
      );
      const block =
        texts(
          inputOf(
            await requestFor(fresh(), PROFILE, { type: "user", text: "Hi." }, placement, {}),
          )[1],
        )[0] ?? "";

      expect(block).toContain(`= \`${placement.home}/skills/.hidden-sys\``);
      expect(block).not.toContain(`= \`${placement.home}/skills/.system\``);
      expect(block).toContain("- skill-creator: (file: r0/skill-creator/SKILL.md)");
    },
  );
});

// Codex reads a root's identity through `canonicalize_for_skill_identity`, which falls back to the path as given on
// any error (`loader/host.rs`); where `skills` under the home is a regular file its system-skill install fails
// (`host_service.rs`) and a walk error is an empty discovery (`loader/discovery.rs`): such a root lists nothing and
// refuses nothing, where an absent home root alone lists the system skills a first run installs.
const UNREADABLE_ROOTS: readonly {
  laid: string;
  files: Readonly<Record<string, string>>;
  roots: number;
  systemSkill: boolean;
}[] = [
  {
    laid: "a regular file where the home's skills and the workspace's .agents stand",
    files: { "home/skills": "a file", "workspace/.agents": "a file" },
    roots: 0,
    systemSkill: false,
  },
  { laid: "a loop at the root", files: {}, roots: 1, systemSkill: true },
];
test.each(UNREADABLE_ROOTS)(
  "$laid lists no skill under it and refuses nothing",
  async ({ laid, files, roots, systemSkill }) => {
    await withPlacement(files, async (placement) => {
      if (laid === "a loop at the root") {
        mkdirSync(join(placement.workspace, ".agents"));
        symlinkSync("skills", join(placement.workspace, ".agents", "skills"));
      }

      const request = await requestFor(
        fresh(),
        PROFILE,
        { type: "user", text: "Hi." },
        placement,
        {},
      );
      const block = texts(inputOf(request)[1])[0] ?? "";

      expect(block.match(/^- `r\d+` = /gm) ?? []).toHaveLength(roots);
      expect(block.includes("- skill-creator: (file: r0/skill-creator/SKILL.md)")).toBe(
        systemSkill,
      );
    });
  },
);

// A relative marker is resolved in the harness's coordinates and mapped once: with the tree laid under the claim's
// own path, the tree's `.git` is the claim's, so the claim is the root and nothing above the tree on this host is
// read.
test("a claim above the tree's own path on this host is the root when the tree holds the marker, the host's parent document never read", async () => {
  await withPlacement(
    {
      "AGENTS.md": "# Above the tree\n",
      "workspace/.git/HEAD": "ref: refs/heads/main\n",
      "workspace/AGENTS.md": "# The tree\n",
    },
    async (placement) => {
      const claimed = { ...placement, workspace: dirname(placement.tree) };
      const all = JSON.stringify(
        inputOf(await requestFor(fresh(), PROFILE, { type: "user", text: "Hi." }, claimed, {})),
      );

      expect(all).toContain("# The tree");
      expect(all).not.toContain("# Above the tree");
    },
  );
});
