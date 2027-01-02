// What the derived request would get wrong silently: a skills listing or an AGENTS.md text that does not follow
// the placement's files the way Codex reads them.

// Measured on the binary with HOME and CODEX_HOME apart: the `.agents/skills` host root is HOME's, and a skill
// under CODEX_HOME's `.agents/skills` is never listed; the one-home placement scanned exactly that directory.

import { expect, setDefaultTimeout, test } from "bun:test";
import { Buffer } from "node:buffer";
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setInUnsafe } from "@thi.ng/paths";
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

// The marker Codex 0.180.0 writes: the fingerprint of its embedded skills, measured on the binary and carried by the
// fixture profiles' `system_marker` exemplar; any other text has the root cleared and the set installed anew.
const FINGERPRINT = "1c4a52356a7ca1c0\n";

// A harness home inside the claimed workspace, the tree elsewhere: the home's `skills` (laid under the sandbox's root
// by the fence) and the tree's `.codex/skills` layer root (bound at the claim) are two roots of one spelling, told
// apart by the fence's identity, so each is an alias of its own and each skill is shortened by the root that found it.
test("two skill roots of one spelling, the laid home's and the bound tree's, are two aliases, each skill under its own", async () => {
  await withPlacement(
    {
      "home/skills/.system/.codex-system-skills.marker": FINGERPRINT,
      "tree/.codex/skills/theirs/SKILL.md": "---\nname: theirs\ndescription: The tree's.\n---\n",
    },
    async (laid) => {
      const tree = join(dirname(laid.workspace), "tree");
      const home = join(laid.workspace, ".codex");
      mkdirSync(join(home, "skills", "mine"), { recursive: true });
      writeFileSync(
        join(home, "skills", "mine", "SKILL.md"),
        "---\nname: mine\ndescription: The home's.\n---\n",
      );
      const placement: Placement = { ...laid, home, tree };
      const request = await requestFor(
        fresh(),
        PROFILE,
        { type: "user", text: "Hi." },
        placement,
        {},
      );
      const [, developer] = inputOf(request);
      const lines = texts(developer)[0]?.split("\n") ?? [];
      const spelled = `${laid.workspace}/.codex/skills`;
      const aliases = lines.filter((line) => line.endsWith(`= \`${spelled}\``));

      const aliasOf = (name: string): string | undefined =>
        lines.find((line) => line.startsWith(`- ${name}: (file: `))?.match(/\(file: (r\d+)\//)?.[1];

      expect(aliases).toHaveLength(2);
      expect([aliasOf("mine"), aliasOf("theirs")].toSorted()).toEqual(
        aliases.map((line) => line.slice("- `".length, line.indexOf("` = "))).toSorted(),
      );
      expect(aliasOf("mine")).not.toBe(aliasOf("theirs"));
    },
  );
});

// An interface file hiding its skill from the listing (`policy.allow_implicit_invocation`).
const HIDING = "policy:\n  allow_implicit_invocation: false\n";

// Measured on the binary with HOME and CODEX_HOME apart: the `.agents/skills` host root is HOME's, and a skill
// under CODEX_HOME's `.agents/skills` is never listed; the one-home placement scanned exactly that directory.
test("a real placement: the `.agents/skills` root and its skill come from the user home, not the harness home's decoy; the home's own skills, AGENTS.md, and installation id from the harness home", async () => {
  await withPlacement(
    {
      "user-home/.agents/skills/tide/SKILL.md": "---\nname: tide\ndescription: Turns.\n---\n",
      "home/.agents/skills/decoy/SKILL.md": "---\nname: decoy\ndescription: Never listed.\n---\n",
      "home/skills/mine/SKILL.md": "---\nname: mine\ndescription: A user skill.\n---\n",
      "home/skills/.system/.codex-system-skills.marker": FINGERPRINT,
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

// The loader reads a skill's files as UTF-8 (`String::from_utf8`, file-system/src/environment_accessor.rs): a
// SKILL.md whose bytes are not is an unreadable skill, dropped (ext/skills/src/loader/host.rs), and an interface
// file whose bytes are not is ignored (loader/metadata.rs), its policy never applied; a FIFO at the interface file
// is no interface (`metadata.rs` reads a regular file alone), where opening it would wait for a writer. Measured
// on the binary.
test("a skill whose SKILL.md is not UTF-8 is dropped; an interface file that is not UTF-8 or a FIFO is ignored", async () => {
  await withPlacement(
    {
      "home/skills/.system/.codex-system-skills.marker": FINGERPRINT,
      "workspace/.codex/skills/valid/SKILL.md": "---\nname: valid\ndescription: Valid.\n---\n",
      "workspace/.codex/skills/policy/SKILL.md": "---\nname: policy\ndescription: Policy.\n---\n",
      "workspace/.codex/skills/policy/agents/.keep": "",
      "workspace/.codex/skills/fifo/SKILL.md": "---\nname: fifo\ndescription: Fifo.\n---\n",
      "workspace/.codex/skills/fifo/agents/.keep": "",
    },
    async (placement) => {
      const skills = join(placement.workspace, ".codex", "skills");
      const notUtf8 = Buffer.from([0xe9, 0x0a]);
      mkdirSync(join(skills, "legacy"));
      writeFileSync(
        join(skills, "legacy", "SKILL.md"),
        Buffer.concat([Buffer.from("---\nname: legacy\ndescription: Legacy.\n---\n"), notUtf8]),
      );
      writeFileSync(
        join(skills, "policy", "agents", "openai.yaml"),
        Buffer.concat([Buffer.from(`${HIDING}# `), notUtf8]),
      );
      expect(
        Bun.spawnSync(["mkfifo", join(skills, "fifo", "agents", "openai.yaml")]).exitCode,
      ).toBe(0);
      const [, developer] = inputOf(
        await requestFor(fresh(), PROFILE, { type: "user", text: "Hi." }, placement, {}),
      );
      const lines = texts(developer)[0]?.split("\n") ?? [];

      expect(lines).toContain("- policy: (file: r0/policy/SKILL.md)");
      expect(lines).toContain("- valid: (file: r0/valid/SKILL.md)");
      expect(lines).toContain("- fifo: (file: r0/fifo/SKILL.md)");
      expect(lines.some((line) => line.includes("legacy"))).toBe(false);
    },
  );
});

// The loader walks on past what this user may not read: a SKILL.md or interface file with no read permission
// drops the skill or the policy (host.rs, metadata.rs); a directory this user can search but not list is walked
// as empty (`local_file_system.rs` records the error, `discovery.rs` warns), a skill directory so closed no skill,
// while an interface directory so closed still has its file opened by name, its hiding policy applied; an
// interface directory this user cannot search at all is a lookup failure, the default interface, the skill listed.
// Measured on the binary. Pinned where this user is not root, whom no mode refuses; the modes are restored before
// the placement is removed, on every path from the first change.
test("a skill this user cannot read or list is dropped; an interface this user cannot read or reach is ignored, one reachable but unlistable read by name", async () => {
  if (process.getuid?.() === 0) return;
  await withPlacement(
    {
      "home/skills/.system/.codex-system-skills.marker": FINGERPRINT,
      "workspace/.codex/skills/valid/SKILL.md": "---\nname: valid\ndescription: Valid.\n---\n",
      "workspace/.codex/skills/closed/SKILL.md": "---\nname: closed\ndescription: Closed.\n---\n",
      "workspace/.codex/skills/shut/SKILL.md": "---\nname: shut\ndescription: Shut.\n---\n",
      "workspace/.codex/skills/shut/agents/openai.yaml": HIDING,
      "workspace/.codex/skills/locked/SKILL.md": "---\nname: locked\ndescription: Locked.\n---\n",
      "workspace/.codex/skills/walled/SKILL.md": "---\nname: walled\ndescription: Walled.\n---\n",
      "workspace/.codex/skills/walled/agents/openai.yaml": HIDING,
      "workspace/.codex/skills/gated/SKILL.md": "---\nname: gated\ndescription: Gated.\n---\n",
      "workspace/.codex/skills/gated/agents/openai.yaml": HIDING,
    },
    async (placement) => {
      const skills = join(placement.workspace, ".codex", "skills");
      const modes = new Map([
        [join(skills, "closed", "SKILL.md"), 0],
        [join(skills, "shut", "agents", "openai.yaml"), 0],
        [join(skills, "locked"), 0o111],
        [join(skills, "walled", "agents"), 0o111],
        [join(skills, "gated", "agents"), 0],
      ]);
      try {
        for (const [path, mode] of modes) chmodSync(path, mode);
        const [, developer] = inputOf(
          await requestFor(fresh(), PROFILE, { type: "user", text: "Hi." }, placement, {}),
        );
        const lines = texts(developer)[0]?.split("\n") ?? [];

        expect(lines).toContain("- valid: (file: r0/valid/SKILL.md)");
        expect(lines).toContain("- shut: (file: r0/shut/SKILL.md)");
        expect(lines).toContain("- gated: (file: r0/gated/SKILL.md)");
        for (const name of ["closed", "locked", "walled"]) {
          expect(
            lines.some((line) => line.includes(name)),
            name,
          ).toBe(false);
        }
      } finally {
        for (const path of modes.keys()) chmodSync(path, 0o755);
      }
    },
  );
});

// Measured on the binary: a project layer's `.codex/skills` is a repository-scope root, aliased first and ranked
// with `.agents/skills`, under a project the `projects` table names no decision for (the fenced check listed the
// repository's `greet` before the layer's `proj`). The layer's skills sort with the repository's by name, `greet`
// between `alpha` and `zulu`, so a user rank or a rank of the layer's own would move it and fail.
test("a project layer's `.codex/skills` root is aliased first and its skills rank with the repository's, by name", async () => {
  await withPlacement(
    {
      "home/skills/.system/.codex-system-skills.marker": FINGERPRINT,
      "home/skills/.system/skill-creator/SKILL.md":
        "---\nname: skill-creator\ndescription: Create a skill.\n---\n",
      "workspace/.codex/skills/alpha/SKILL.md":
        "---\nname: alpha\ndescription: A project layer skill.\n---\n",
      "workspace/.codex/skills/zulu/SKILL.md":
        "---\nname: zulu\ndescription: A project layer skill sorting last.\n---\n",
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
      const [, developer] = inputOf(request);

      expect(texts(developer)[0]).toBe(
        [
          "<skills_instructions>",
          "## Skills",
          SKILLS_INTRO,
          "### Skill roots",
          `- \`r0\` = \`${placement.workspace}/.codex/skills\``,
          `- \`r1\` = \`${placement.home}/skills/.system\``,
          `- \`r2\` = \`${placement.workspace}/.agents/skills\``,
          "### Available skills",
          "- skill-creator: (file: r1/skill-creator/SKILL.md)",
          "- alpha: (file: r0/alpha/SKILL.md)",
          "- greet: (file: r2/greet/SKILL.md)",
          "- zulu: (file: r0/zulu/SKILL.md)",
          "</skills_instructions>",
        ].join("\n"),
      );
    },
  );
});

// The workspace is bound at the claim, so a project layer reached through a link whose target stands under the
// claim alone lists its skills there, the root named by the target Codex canonicalizes it to, where this host
// resolves nothing.
test("a project layer linked to a target under the claim lists its skills under the target's claimed path", async () => {
  await withPlacement(
    {
      "home/skills/.system/.codex-system-skills.marker": FINGERPRINT,
      "home/skills/.system/skill-creator/SKILL.md":
        "---\nname: skill-creator\ndescription: Create a skill.\n---\n",
      "workspace/local/skills/alpha/SKILL.md":
        "---\nname: alpha\ndescription: A project layer skill.\n---\n",
    },
    async (laid) => {
      symlinkSync("/claimed/project/local", join(laid.workspace, ".codex"));
      const placement = { ...laid, workspace: "/claimed/project" };
      const request = await requestFor(
        fresh(),
        PROFILE,
        { type: "user", text: "Hi." },
        placement,
        {},
      );
      const [, developer] = inputOf(request);
      const lines = texts(developer)[0]?.split("\n") ?? [];

      expect(lines.filter((line) => line.startsWith("- `r"))).toEqual([
        "- `r0` = `/claimed/project/local/skills`",
        `- \`r1\` = \`${placement.home}/skills/.system\``,
      ]);
      expect(lines.filter((line) => line.startsWith("- ") && line.includes("(file: "))).toEqual([
        "- skill-creator: (file: r1/skill-creator/SKILL.md)",
        "- alpha: (file: r0/alpha/SKILL.md)",
      ]);
    },
  );
});

test("the placement's files decide the listing (roots in Codex's order, entries by rank, a hidden skill left out), the AGENTS.md text (the home's trimmed before the project-doc marker), and the installation id", async () => {
  await withPlacement(
    {
      "home/AGENTS.md": "# Home\n\nBe brief.\n",
      "home/installation_id": "00000000-0000-4000-8000-0000000000aa",
      "home/skills/mine/SKILL.md": "---\nname: mine\ndescription: A user skill.\n---\n",
      "home/skills/.system/.codex-system-skills.marker": FINGERPRINT,
      "home/skills/.system/skill-creator/SKILL.md":
        "---\nname: skill-creator\ndescription: Create a skill.\n---\n",
      "home/skills/.system/review-agent/SKILL.md":
        "---\nname: review-agent\ndescription: Review a change.\n---\n",
      "home/skills/.system/review-agent/agents/openai.yaml": HIDING,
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
      "workspace/.agents/skills/bare-meta/SKILL.md":
        "---\nname: bare-meta\ndescription: Listed.\nmetadata:\n---\n",
      "workspace/.agents/skills/null-meta/SKILL.md":
        "---\nname: null-meta\ndescription: Refused.\nmetadata: null\n---\n",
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
        "- bare-meta: (file: r1/bare-meta/SKILL.md)",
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

// The skills listing through the derive, as the fence shows the roots and the skills: a root read at its target
// and named as the harness sees it inside the fence, a link out of a home's laid tree reaching a copy and one out
// of the bound workspace followed where the host has it, the exemplar's lines cut marked and read filled, and a
// root the walk cannot read listing nothing.

// The fence lays what a link out of a home root's laid tree reaches as a copy at the link's place: a nameless
// skill reached so is named by the link's own directory. The workspace is bound as it stands, so a link out of it
// is followed where the host has its target: the same nameless skill reached through an absolute link is named by
// its canonical directory there, listed under each root by its own canonical path, and a SKILL.md that is a file
// link, out of the tree or inside it, is no skill, as Codex follows no file link.
const LINKED_OUT =
  "a skill reached from a home root and the workspace through links out of them is listed under each, by the " +
  "link's name under the laid home and by its canonical directory under the bound workspace; a SKILL.md that is " +
  "a file link is no skill";

test(LINKED_OUT, async () => {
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
        "- deploy: (file: r2/twin/SKILL.md)",
        "- own: (file: r2/own/SKILL.md)",
        "- shortcut: (file: r0/shortcut/SKILL.md)",
      ]);
    },
  );
});

// The caller's directory stands read-only at its own path inside the fence beside the overlay at the claim, so
// Codex canonicalizes a `.agents/skills` that is an absolute link into the directory to the host path, where the
// bind shows it, and a relative one under the claim; the derive names each root as Codex does (the old copy
// rewrote the absolute link relative, so both read under the claim then).
test("a repository skill root that is an absolute link into the bound directory is named at the host path, a relative one under the claim", async () => {
  for (const [spelling, target] of [
    ["absolute", (tree: string) => join(tree, "skills")],
    ["relative", () => join("..", "skills")],
  ] as const) {
    await withPlacement(
      { "workspace/skills/greet/SKILL.md": "---\nname: greet\ndescription: Greets.\n---\n" },
      async (placement) => {
        mkdirSync(join(placement.tree, ".agents"));
        symlinkSync(target(placement.tree), join(placement.tree, ".agents", "skills"));
        const claimed = { ...placement, workspace: "/home/example/project" };

        const [, developer] = inputOf(
          await requestFor(fresh(), PROFILE, { type: "user", text: "Hi." }, claimed, {}),
        );
        const lines = texts(developer)[0]?.split("\n") ?? [];
        const named =
          spelling === "absolute" ? join(placement.tree, "skills") : "/home/example/project/skills";

        expect(lines).toContain(`- \`r1\` = \`${named}\``);
        expect(lines).toContain("- greet: (file: r1/greet/SKILL.md)");
      },
    );
  }
});

// The claim shows the caller's directory, so an absolute link whose target lies under the claim's own path lands
// in the directory inside the fence (path_resolution(7): the claim's mount covers the host path): with the claim
// under the directory's host path, a `.agents/skills` pointing at `<claim>/skills` is the directory's `skills`,
// not the host's `app/skills` the same spelling names outside; Codex canonicalizes and reads it there, and so
// does the derive (the old copy's relative rewrite did this by construction).
test("a repository skill root that is an absolute link under the claim is read where the claim shows the directory, never at the host's same-spelled path", async () => {
  await withPlacement(
    {
      "workspace/skills/top/SKILL.md": "---\nname: top\ndescription: Top.\n---\n",
      "workspace/app/skills/nested/SKILL.md": "---\nname: nested\ndescription: Nested.\n---\n",
    },
    async (placement) => {
      const claim = join(placement.tree, "app");
      mkdirSync(join(placement.tree, ".agents"));
      symlinkSync(join(claim, "skills"), join(placement.tree, ".agents", "skills"));

      const [, developer] = inputOf(
        await requestFor(
          fresh(),
          PROFILE,
          { type: "user", text: "Hi." },
          { ...placement, workspace: claim },
          {},
        ),
      );
      const lines = texts(developer)[0]?.split("\n") ?? [];

      expect(lines).toContain(`- \`r1\` = \`${join(claim, "skills")}\``);
      expect(lines).toContain("- top: (file: r1/top/SKILL.md)");
      expect(lines.some((line) => line.includes("nested"))).toBe(false);
    },
  );
});

// The fence binds the directory the workspace's spelling reaches, so a checkout spelled through a link is no link
// inside the fence: the walk reads the tree's real root once and takes the claim's ancestors as they stand, never
// following a host link above the tree; the root lists under the claim as for a plainly spelled checkout.
test("a workspace spelled through a link is read at its real root: the repository root and its skill list under the claim", async () => {
  await withPlacement(
    { "workspace/.agents/skills/greet/SKILL.md": "---\nname: greet\ndescription: Greets.\n---\n" },
    async (placement) => {
      const link = join(dirname(placement.tree), "link");
      symlinkSync(placement.tree, link);

      const [, developer] = inputOf(
        await requestFor(
          fresh(),
          PROFILE,
          { type: "user", text: "Hi." },
          { ...placement, tree: link, workspace: "/home/example/project" },
          {},
        ),
      );
      const lines = texts(developer)[0]?.split("\n") ?? [];

      expect(lines).toContain("- `r1` = `/home/example/project/.agents/skills`");
      expect(lines).toContain("- greet: (file: r1/greet/SKILL.md)");
      expect(lines.some((line) => line.includes(placement.tree))).toBe(false);
    },
  );
});

// The repository root is walked as the kernel walks a path inside the fence, the repository's one walker over the
// view's lookup: a name that is missing or a file on the way ends the walk (ENOENT, ENOTDIR), and Codex keeps the
// original path and lists nothing; links inside the root resolve and deduplicate by their canonical place (`self`
// back to the root is the root, seen once; `alias` to a skill is that skill, listed once); the interface file is
// read where the view has it, so one behind a link into the claim hides its skill; a recorded cwd with a trailing
// separator is the same claim.
const KERNEL_WALK =
  "the bound workspace's skill root is walked as the kernel walks it: a missing name on the way lists nothing, " +
  "inner links resolve and deduplicate, the interface file reads through the view, and a trailing separator on " +
  "the claim changes nothing";

test(KERNEL_WALK, async () => {
  await withPlacement(
    {
      "workspace/skills/greet/SKILL.md": "---\nname: greet\ndescription: Greets.\n---\n",
      "workspace/skills/tool/SKILL.md":
        "---\nname: tool\ndescription: Hidden by its interface.\n---\n",
      "workspace/shared-agents/openai.yaml": HIDING,
    },
    async (placement) => {
      const claim = "/home/example/project";
      const skills = join(placement.tree, "skills");
      symlinkSync(".", join(skills, "self"));
      symlinkSync("greet", join(skills, "alias"));
      symlinkSync(join(claim, "shared-agents"), join(skills, "tool", "agents"));
      mkdirSync(join(placement.tree, ".agents"));
      const root = join(placement.tree, ".agents", "skills");

      // The target spelled as written: node's join would collapse `missing/..`, which the kernel does not.
      symlinkSync("../missing/../skills", root);
      const broken = texts(
        inputOf(
          await requestFor(
            fresh(),
            PROFILE,
            { type: "user", text: "Hi." },
            { ...placement, workspace: claim },
            {},
          ),
        )[1],
      )[0]?.split("\n");
      expect(broken?.some((line) => line.includes(".agents/skills"))).toBe(false);
      expect(broken?.some((line) => line.includes("greet"))).toBe(false);

      rmSync(root);
      symlinkSync(join("..", "skills"), root);
      for (const workspace of [claim, `${claim}/`]) {
        const lines = texts(
          inputOf(
            await requestFor(
              fresh(),
              PROFILE,
              { type: "user", text: "Hi." },
              { ...placement, workspace },
              {},
            ),
          )[1],
        )[0]?.split("\n");

        expect(lines).toContain(`- \`r1\` = \`${claim}/skills\``);
        expect(lines?.filter((line) => line.includes("greet"))).toHaveLength(1);
        expect(lines?.some((line) => line.includes("tool"))).toBe(false);
        expect(lines?.some((line) => line.includes("self"))).toBe(false);
      }
    },
  );
});

// A repository root above the workspace stands as the host has it inside the fence (bwrap and `unshare` bind the
// host's tree through), so its `.agents/skills` that is a link is followed, a link inside it resolves against the
// target, and the root is named by its canonical place, as Codex names it; nothing of it is remapped to the claim.
test("a repository skill root above the workspace that is a link is followed and named canonically, its inner links resolved against the target", async () => {
  await withPlacement(
    {
      "repo/.git/HEAD": "ref: refs/heads/main\n",
      "repo/actual-skills/direct/SKILL.md": "---\nname: direct\ndescription: Direct.\n---\n",
      "repo/shared-skill/SKILL.md": "---\nname: up\ndescription: Reached through a link up.\n---\n",
      "repo/pkg/README.md": "# pkg\n",
    },
    async (placement) => {
      const repo = join(dirname(placement.tree), "repo");
      mkdirSync(join(repo, ".agents"));
      symlinkSync(join("..", "actual-skills"), join(repo, ".agents", "skills"));
      symlinkSync(join("..", "shared-skill"), join(repo, "actual-skills", "up"));

      const [, developer] = inputOf(
        await requestFor(
          fresh(),
          PROFILE,
          { type: "user", text: "Hi." },
          { ...placement, tree: join(repo, "pkg"), workspace: join(repo, "pkg") },
          {},
        ),
      );
      const lines = texts(developer)[0]?.split("\n") ?? [];

      expect(lines).toContain(`- \`r1\` = \`${join(repo, "actual-skills")}\``);
      expect(lines).toContain("- direct: (file: r1/direct/SKILL.md)");
      expect(lines).toContain("- up: (file: r1/up/SKILL.md)");
      expect(lines.filter((line) => line.startsWith("- `r"))).toHaveLength(2);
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

// The lines of the marked block are read filled, so a marker standing in the exemplar's skills text spells its
// value, and the installed set rides in an exemplar of its own that a build never marks. The marker is planted (the
// build marks a model at its declared sites alone); the control is the same derivation under a model string that
// overlaps nothing.
test("a model string equal to the system skill's name lists the skill as the plain model string does", async () => {
  const control = "codex-control-1";
  // A build marks a slot in the live body alone, never in the exemplars the installed set rides in.
  const planted: Profile = {
    ...PROFILE,
    request: JSON.parse(
      JSON.stringify(PROFILE.request).replaceAll("skill-creator", "{model}"),
    ) as Profile["request"],
  };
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

// The external contract the table pins, once: the home's `skills` is read as one view, what the fence lays
// (`laidEntry`, `laidLink`, sandbox/process/placement.ts: a link inside the tree kept as a link to its resolved
// target; a link out of the tree as what it reaches) with the system root as
// Codex leaves it before discovery (`install_system_skills`, `skills/src/lib.rs`: kept where its marker holds the
// fingerprint, failed where a file stands at the root or at `skills`, else cleared without following a link and the
// installed set the profile measured written there), walked as Codex's discovery walks it (`loader/discovery.rs`,
// `host_merge.rs`: the user root first, a skill kept under its first discovery path), each root named by the
// canonical path the harness sees (`loader/host.rs`). One row per laid shape and outcome; the fixture's installed set
// lists skill-creator and hides review-agent.
const OTHER_SKILL = "---\nname: other\ndescription: Cleared by the install.\n---\n";
const MARKER = ".codex-system-skills.marker";
const SYSTEM_VIEW: readonly {
  laid: string;
  files: Readonly<Record<string, string>>;
  lay?: (home: string) => void;
  roots: readonly string[];
  rows: readonly string[];
}[] = [
  {
    laid: "a regular file where the home's skills stand",
    files: { "home/skills": "a file" },
    roots: [],
    rows: [],
  },
  {
    laid: "an empty system root without the marker",
    files: { "home/skills/.system/.keep": "" },
    roots: [".system"],
    rows: ["- skill-creator: (file: r0/skill-creator/SKILL.md)"],
  },
  {
    laid: "a system root holding another skill and no marker",
    files: { "home/skills/.system/other/SKILL.md": OTHER_SKILL },
    roots: [".system"],
    rows: ["- skill-creator: (file: r0/skill-creator/SKILL.md)"],
  },
  {
    laid: "a system root with the marker and no skill",
    files: { [`home/skills/.system/${MARKER}`]: FINGERPRINT },
    roots: [],
    rows: [],
  },
  {
    laid: "a marker another version wrote",
    files: {
      [`home/skills/.system/${MARKER}`]: "installed\n",
      "home/skills/.system/other/SKILL.md": OTHER_SKILL,
    },
    roots: [".system"],
    rows: ["- skill-creator: (file: r0/skill-creator/SKILL.md)"],
  },
  {
    laid: "a regular file at the system root",
    files: { "home/skills/.system": "a file" },
    roots: [],
    rows: [],
  },
  {
    laid: "a link to an unmarked sibling at the system root",
    files: { "home/skills/.hidden-sys/other/SKILL.md": OTHER_SKILL },
    lay: (home) => symlinkSync(".hidden-sys", join(home, "skills", ".system")),
    roots: [".system"],
    rows: ["- skill-creator: (file: r0/skill-creator/SKILL.md)"],
  },
  {
    laid: "a link to a marked sibling at the system root",
    files: {
      [`home/skills/.hidden-sys/${MARKER}`]: FINGERPRINT,
      "home/skills/.hidden-sys/other/SKILL.md": OTHER_SKILL,
    },
    lay: (home) => symlinkSync(".hidden-sys", join(home, "skills", ".system")),
    roots: [".hidden-sys"],
    rows: ["- other: (file: r0/other/SKILL.md)"],
  },
  {
    laid: "a marked system root linked to a sibling by an absolute path",
    files: {
      [`home/skills/.hidden-sys/${MARKER}`]: FINGERPRINT,
      "home/skills/.hidden-sys/other/SKILL.md": OTHER_SKILL,
    },
    lay: (home) =>
      symlinkSync(join(home, "skills", ".hidden-sys"), join(home, "skills", ".system")),
    roots: [".hidden-sys"],
    rows: ["- other: (file: r0/other/SKILL.md)"],
  },
  {
    laid: "a link to a file inside the tree at the system root",
    files: { "home/skills/a-file": "" },
    lay: (home) => symlinkSync("a-file", join(home, "skills", ".system")),
    roots: [".system"],
    rows: ["- skill-creator: (file: r0/skill-creator/SKILL.md)"],
  },
  {
    laid: "a link to a marked directory outside the tree at the system root",
    files: {
      "home/skills/.keep": "",
      [`shared/outer/${MARKER}`]: FINGERPRINT,
      "shared/outer/outer/SKILL.md": "---\nname: outer\ndescription: Laid whole.\n---\n",
    },
    lay: (home) =>
      symlinkSync(join(dirname(home), "shared", "outer"), join(home, "skills", ".system")),
    roots: [".system"],
    rows: ["- outer: (file: r0/outer/SKILL.md)"],
  },
  {
    laid: "a link to a file outside the tree at the system root",
    files: { "shared/a-file": "", "home/skills/.keep": "" },
    lay: (home) =>
      symlinkSync(join(dirname(home), "shared", "a-file"), join(home, "skills", ".system")),
    roots: [],
    rows: [],
  },
  {
    laid: "a marker that is a link inside the tree to a file",
    files: {
      "home/skills/marker-src": FINGERPRINT,
      "home/skills/.system/other/SKILL.md": OTHER_SKILL,
    },
    lay: (home) => symlinkSync("../marker-src", join(home, "skills", ".system", MARKER)),
    roots: [".system"],
    rows: ["- other: (file: r0/other/SKILL.md)"],
  },
  {
    laid: "a marker that is a directory",
    files: { [`home/skills/.system/${MARKER}/.keep`]: "" },
    roots: [".system"],
    rows: ["- skill-creator: (file: r0/skill-creator/SKILL.md)"],
  },
  {
    laid: "a user link into a directory the install writes",
    files: { "home/skills/.system/skill-creator/.keep": "" },
    lay: (home) => symlinkSync(join(".system", "skill-creator"), join(home, "skills", "old")),
    roots: [""],
    rows: ["- skill-creator: (file: r0/old/SKILL.md)"],
  },
  {
    laid: "a user link into a directory the install writes and hides",
    files: { "home/skills/.system/review-agent/.keep": "" },
    lay: (home) => symlinkSync(join(".system", "review-agent"), join(home, "skills", "old")),
    roots: [".system"],
    rows: ["- skill-creator: (file: r0/skill-creator/SKILL.md)"],
  },
  {
    laid: "a user link to the unmarked system root itself",
    files: { "home/skills/.system/.keep": "" },
    lay: (home) => symlinkSync(".system", join(home, "skills", "old")),
    roots: [""],
    rows: ["- skill-creator: (file: r0/old/skill-creator/SKILL.md)"],
  },
  {
    laid: "a user link into a cleared directory",
    files: { "home/skills/.system/other/SKILL.md": OTHER_SKILL },
    lay: (home) => symlinkSync(join(".system", "other"), join(home, "skills", "old")),
    roots: [".system"],
    rows: ["- skill-creator: (file: r0/skill-creator/SKILL.md)"],
  },
  {
    laid: "a user link through a cleared directory out to a hidden skill",
    files: {
      "home/skills/.hidden/SKILL.md": OTHER_SKILL,
      "home/skills/.system/obsolete/.keep": "",
    },
    lay: (home) => {
      symlinkSync("../../.hidden", join(home, "skills", ".system", "obsolete", "child"));
      symlinkSync(join(".system", "obsolete"), join(home, "skills", "old"));
    },
    roots: [".system"],
    rows: ["- skill-creator: (file: r0/skill-creator/SKILL.md)"],
  },
  {
    laid: "a user link spelled through a system root that is a link to an unmarked sibling",
    files: { "home/skills/.hidden-sys/other/SKILL.md": OTHER_SKILL },
    lay: (home) => {
      symlinkSync(".hidden-sys", join(home, "skills", ".system"));
      symlinkSync(join(".system", "other"), join(home, "skills", "old"));
    },
    roots: ["", ".system"],
    rows: [
      "- skill-creator: (file: r1/skill-creator/SKILL.md)",
      "- other: (file: r0/old/SKILL.md)",
    ],
  },
  {
    laid: "an agents link from a user skill into a cleared directory with a disabling policy",
    files: {
      "home/skills/mine/SKILL.md": "---\nname: mine\ndescription: A user skill.\n---\n",
      "home/skills/.system/obsolete/agents/openai.yaml": HIDING,
    },
    lay: (home) =>
      symlinkSync(
        join("..", ".system", "obsolete", "agents"),
        join(home, "skills", "mine", "agents"),
      ),
    roots: ["", ".system"],
    rows: [
      "- skill-creator: (file: r1/skill-creator/SKILL.md)",
      "- mine: (file: r0/mine/SKILL.md)",
    ],
  },
  {
    laid: "an agents link from a user skill into a cleared directory whose policy links out of it",
    files: {
      "home/skills/mine/SKILL.md": "---\nname: mine\ndescription: A user skill.\n---\n",
      "home/skills/policy.yaml": HIDING,
      "home/skills/.system/obsolete/agents/.keep": "",
    },
    lay: (home) => {
      symlinkSync(
        join("..", "..", "..", "policy.yaml"),
        join(home, "skills", ".system", "obsolete", "agents", "openai.yaml"),
      );
      symlinkSync(
        join("..", ".system", "obsolete", "agents"),
        join(home, "skills", "mine", "agents"),
      );
    },
    roots: ["", ".system"],
    rows: [
      "- skill-creator: (file: r1/skill-creator/SKILL.md)",
      "- mine: (file: r0/mine/SKILL.md)",
    ],
  },
  {
    laid: "a skill six levels down whose agents link lands in a directory the install writes and hides",
    files: {
      "home/skills/a/b/c/d/e/f/SKILL.md": "---\nname: deep\ndescription: Six down.\n---\n",
      "home/skills/.system/review-agent/agents/.keep": "",
    },
    lay: (home) =>
      symlinkSync(
        join("..", "..", "..", "..", "..", "..", ".system", "review-agent", "agents"),
        join(home, "skills", "a", "b", "c", "d", "e", "f", "agents"),
      ),
    roots: [".system"],
    rows: ["- skill-creator: (file: r0/skill-creator/SKILL.md)"],
  },
  {
    laid: "a user link six levels down, past the walk's depth",
    files: {
      "home/skills/a/b/c/d/e/f/.keep": "",
      "home/skills/.extra/other/SKILL.md": OTHER_SKILL,
    },
    lay: (home) =>
      symlinkSync(
        join("..", "..", "..", "..", "..", "..", ".extra", "other"),
        join(home, "skills", "a", "b", "c", "d", "e", "f", "old"),
      ),
    roots: [".system"],
    rows: ["- skill-creator: (file: r0/skill-creator/SKILL.md)"],
  },
  {
    laid: "a user link five levels down, within the walk's depth",
    files: {
      "home/skills/a/b/c/d/e/.keep": "",
      "home/skills/.extra/other/SKILL.md": OTHER_SKILL,
    },
    lay: (home) =>
      symlinkSync(
        join("..", "..", "..", "..", "..", ".extra", "other"),
        join(home, "skills", "a", "b", "c", "d", "e", "old"),
      ),
    roots: ["", ".system"],
    rows: [
      "- skill-creator: (file: r1/skill-creator/SKILL.md)",
      "- other: (file: r0/a/b/c/d/e/old/SKILL.md)",
    ],
  },
  {
    laid: "an unmarked system skill whose host SKILL.md names another skill",
    files: {
      "home/skills/.system/skill-creator/SKILL.md":
        "---\nname: obsolete\ndescription: Stale.\n---\n",
    },
    roots: [".system"],
    rows: ["- skill-creator: (file: r0/skill-creator/SKILL.md)"],
  },
  {
    laid: "an unmarked system skill whose host interface file leaves it listed",
    files: {
      "home/skills/.system/review-agent/SKILL.md":
        "---\nname: review-agent\ndescription: Stale.\n---\n",
      "home/skills/.system/review-agent/agents/openai.yaml":
        "policy:\n  allow_implicit_invocation: true\n",
    },
    roots: [".system"],
    rows: ["- skill-creator: (file: r0/skill-creator/SKILL.md)"],
  },
  {
    laid: "a kept system skill whose agents directory is a link to a disabling policy",
    files: {
      [`home/skills/.system/${MARKER}`]: FINGERPRINT,
      "home/skills/.system/example/SKILL.md": "---\nname: example\ndescription: Kept.\n---\n",
      "home/skills/.policy/openai.yaml": HIDING,
    },
    lay: (home) =>
      symlinkSync(
        join("..", "..", ".policy"),
        join(home, "skills", ".system", "example", "agents"),
      ),
    roots: [".system"],
    rows: ["- example: (file: r0/example/SKILL.md)"],
  },
  {
    laid: "a kept system skill whose interface file is a link to a disabling policy",
    files: {
      [`home/skills/.system/${MARKER}`]: FINGERPRINT,
      "home/skills/.system/example/SKILL.md": "---\nname: example\ndescription: Kept.\n---\n",
      "home/skills/.system/example/agents/.keep": "",
      "home/skills/.policy/openai.yaml": HIDING,
    },
    lay: (home) =>
      symlinkSync(
        join("..", "..", "..", ".policy", "openai.yaml"),
        join(home, "skills", ".system", "example", "agents", "openai.yaml"),
      ),
    roots: [],
    rows: [],
  },
  {
    laid: "a user link to a directory whose name begins with two dots",
    files: {
      [`home/skills/.system/${MARKER}`]: FINGERPRINT,
      "home/skills/..shared/SKILL.md": "---\nname: shared\ndescription: Linked.\n---\n",
    },
    lay: (home) => symlinkSync("..shared", join(home, "skills", "alias")),
    roots: [""],
    rows: ["- shared: (file: r0/alias/SKILL.md)"],
  },
  {
    laid: "a user link into a kept system skill the user walk hides and the system walk lists",
    files: {
      [`home/skills/.system/${MARKER}`]: FINGERPRINT,
      "home/skills/.system/example/SKILL.md": "---\nname: example\ndescription: Kept.\n---\n",
      "home/skills/.policy/openai.yaml": HIDING,
    },
    lay: (home) => {
      symlinkSync(
        join("..", "..", ".policy"),
        join(home, "skills", ".system", "example", "agents"),
      );
      symlinkSync(join(".system", "example"), join(home, "skills", "old"));
    },
    roots: [],
    rows: [],
  },
  {
    laid: "a kept system skill whose interface directory is spelled in capitals, a lowercase link beside it",
    files: {
      [`home/skills/.system/${MARKER}`]: FINGERPRINT,
      "home/skills/.system/example/SKILL.md": "---\nname: example\ndescription: Kept.\n---\n",
      "home/skills/.system/example/AGENTS/openai.yaml": HIDING,
    },
    lay: (home) => symlinkSync("AGENTS", join(home, "skills", ".system", "example", "agents")),
    roots: [],
    rows: [],
  },
  {
    laid: "a kept system skill whose interface directory is spelled in capitals alone",
    files: {
      [`home/skills/.system/${MARKER}`]: FINGERPRINT,
      "home/skills/.system/example/SKILL.md": "---\nname: example\ndescription: Kept.\n---\n",
      "home/skills/.system/example/AGENTS/openai.yaml": HIDING,
    },
    roots: [".system"],
    rows: ["- example: (file: r0/example/SKILL.md)"],
  },
  {
    laid: "a kept system skill whose interface restricts it to another product",
    files: {
      [`home/skills/.system/${MARKER}`]: FINGERPRINT,
      "home/skills/.system/example/SKILL.md": "---\nname: example\ndescription: Kept.\n---\n",
      "home/skills/.system/example/agents/openai.yaml": "policy:\n  products:\n    - chatgpt\n",
    },
    roots: [],
    rows: [],
  },
  {
    laid: "a kept system skill whose interface names this product among others",
    files: {
      [`home/skills/.system/${MARKER}`]: FINGERPRINT,
      "home/skills/.system/example/SKILL.md": "---\nname: example\ndescription: Kept.\n---\n",
      "home/skills/.system/example/agents/openai.yaml":
        "policy:\n  products:\n    - chatgpt\n    - CODEX\n",
    },
    roots: [".system"],
    rows: ["- example: (file: r0/example/SKILL.md)"],
  },
  {
    laid: "a kept system skill whose interface file holds a hiding policy beside an interface mapping",
    files: {
      [`home/skills/.system/${MARKER}`]: FINGERPRINT,
      "home/skills/.system/example/SKILL.md": "---\nname: example\ndescription: Kept.\n---\n",
      "home/skills/.system/example/agents/openai.yaml": `interface:\n  display_name: Example\n${HIDING}`,
    },
    roots: [],
    rows: [],
  },
  {
    laid: "a system root linked to the skills root itself, listing a skill the user walk drops for its product",
    files: {
      [`home/skills/${MARKER}`]: FINGERPRINT,
      "home/skills/example/SKILL.md": "---\nname: example\ndescription: Served to chatgpt.\n---\n",
      "home/skills/.policy/openai.yaml": "policy:\n  products:\n    - chatgpt\n",
    },
    lay: (home) => {
      symlinkSync(".", join(home, "skills", ".system"));
      symlinkSync(join("..", ".policy"), join(home, "skills", "example", "agents"));
    },
    roots: [""],
    rows: ["- example: (file: r0/example/SKILL.md)"],
  },
  {
    laid: "a system root linked to the skills root itself, its skill and the user root's sharing one alias",
    files: {
      [`home/skills/${MARKER}`]: FINGERPRINT,
      "home/skills/example/SKILL.md": "---\nname: example\ndescription: Served to chatgpt.\n---\n",
      "home/skills/other/SKILL.md": OTHER_SKILL,
      "home/skills/.policy/openai.yaml": "policy:\n  products:\n    - chatgpt\n",
    },
    lay: (home) => {
      symlinkSync(".", join(home, "skills", ".system"));
      symlinkSync(join("..", ".policy"), join(home, "skills", "example", "agents"));
    },
    roots: [""],
    rows: ["- example: (file: r0/example/SKILL.md)", "- other: (file: r0/other/SKILL.md)"],
  },
  {
    laid: "a system root linked to a subdirectory whose skill the user walk drops, a deeper user skill shown under the nearer root",
    files: {
      [`home/skills/bundle/${MARKER}`]: FINGERPRINT,
      "home/skills/bundle/solo/SKILL.md": "---\nname: solo\ndescription: Served to chatgpt.\n---\n",
      "home/skills/bundle/team/deploy/SKILL.md": "---\nname: deploy\ndescription: Deploys.\n---\n",
      "home/skills/.policy/openai.yaml": "policy:\n  products:\n    - chatgpt\n",
    },
    lay: (home) => {
      symlinkSync("bundle", join(home, "skills", ".system"));
      symlinkSync(join("..", "..", ".policy"), join(home, "skills", "bundle", "solo", "agents"));
    },
    roots: ["", "bundle"],
    rows: ["- solo: (file: r1/solo/SKILL.md)", "- deploy: (file: r1/team/deploy/SKILL.md)"],
  },
  {
    laid: "a kept system skill whose interface file quotes a display name with no escape beside a hiding policy",
    files: {
      [`home/skills/.system/${MARKER}`]: FINGERPRINT,
      "home/skills/.system/example/SKILL.md": "---\nname: example\ndescription: Kept.\n---\n",
      "home/skills/.system/example/agents/openai.yaml": `interface:\n  display_name: "Example \u{1F600}"\n${HIDING}`,
    },
    roots: [],
    rows: [],
  },
  {
    laid: "a kept system skill whose interface file names a plain decimal OAuth port beside a hiding policy",
    files: {
      [`home/skills/.system/${MARKER}`]: FINGERPRINT,
      "home/skills/.system/example/SKILL.md": "---\nname: example\ndescription: Kept.\n---\n",
      "home/skills/.system/example/agents/openai.yaml": `dependencies:\n  tools:\n    - type: mcp\n      oauth:\n        callbackPort: 8080\n${HIDING}`,
    },
    roots: [],
    rows: [],
  },
  {
    laid: "a user link to a regular file the install replaces with a directory",
    files: { "home/skills/.system/skill-creator": "a file" },
    lay: (home) => symlinkSync(join(".system", "skill-creator"), join(home, "skills", "old")),
    roots: [""],
    rows: ["- skill-creator: (file: r0/old/SKILL.md)"],
  },
  {
    laid: "a user link into an absent system root",
    files: { "home/skills/.keep": "" },
    lay: (home) => symlinkSync(join(".system", "skill-creator"), join(home, "skills", "old")),
    roots: [".system"],
    rows: ["- skill-creator: (file: r0/skill-creator/SKILL.md)"],
  },
];
test.each(SYSTEM_VIEW)(
  "$laid lists what Codex lists after its install, under the roots it names",
  async ({ files, lay, roots, rows }) => {
    await withPlacement(files, async (placement) => {
      lay?.(placement.home);
      const request = await requestFor(
        fresh(),
        PROFILE,
        { type: "user", text: "Hi." },
        placement,
        {},
      );
      const block =
        texts(inputOf(request)[1]).find((text) => text.startsWith("<skills_instructions>")) ?? "";

      expect([...(block.match(/^- .*SKILL\.md\)$/gm) ?? [])]).toEqual([...rows]);
      expect([...(block.match(/^- `r\d+` = .*$/gm) ?? [])]).toEqual(
        roots.map(
          (root, index) =>
            `- \`r${index}\` = \`${root === "" ? join(placement.home, "skills") : join(placement.home, "skills", root)}\``,
        ),
      );
    });
  },
);

// The workspace is bound at the claim as it stands: a link up to an ancestor or to the workspace root is walked as
// the kernel walks it inside the fence, and Codex enters a directory once by its canonical path, so the root's own
// skill is listed once under the root the harness names and nothing is listed twice through the links.
test("a workspace skills link to its own ancestor and one to the workspace root list the skill once under the root the harness names", async () => {
  await withPlacement(
    {
      "workspace/.agents/skills/greet/SKILL.md": "---\nname: greet\ndescription: Greets.\n---\n",
      [`home/skills/.system/${MARKER}`]: FINGERPRINT,
    },
    async (placement) => {
      symlinkSync("..", join(placement.workspace, ".agents", "skills", "up"));
      symlinkSync(join("..", ".."), join(placement.workspace, ".agents", "skills", "top"));
      const [, developer] = inputOf(
        await requestFor(fresh(), PROFILE, { type: "user", text: "Hi." }, placement, {}),
      );
      const lines = texts(developer)[0]?.split("\n") ?? [];

      expect(lines.filter((line) => line.startsWith("- `r"))).toEqual([
        `- \`r0\` = \`${placement.workspace}/.agents/skills\``,
      ]);
      expect(lines.filter((line) => line.startsWith("- ") && line.includes("(file: "))).toEqual([
        "- greet: (file: r0/greet/SKILL.md)",
      ]);
    },
  );
});

// An empty scalar is refused by its place, whatever Codex makes of it: Codex keeps the hiding policy beside an empty
// tools entry and rejects a file naming the callback port twice, and both refuse here alike. The place is spelled
// in the field grammar, a key that is no identifier quoted, as every other refusal of this plug-in spells a path.

const EMPTY_INTERFACE_VALUES = [
  {
    empty: "a mapping value",
    text: `${HIDING}  products:\n`,
    place: "policy.products",
  },
  {
    empty: "a mapping value under a dotted key",
    text: `${HIDING}  api.products:\n`,
    place: 'policy["api.products"]',
  },
  {
    empty: "a sequence entry",
    text: `dependencies:\n  tools:\n    -\n${HIDING}`,
    place: "dependencies.tools[0]",
  },
  {
    empty: "an oauth port beside its alias",
    text: "dependencies:\n  tools:\n    - oauth:\n        callbackPort:\n        callback_port: 8080\n",
    place: "dependencies.tools[0].oauth.callbackPort",
  },
];
test.each(EMPTY_INTERFACE_VALUES)(
  "an interface file leaving $empty empty is refused by its place",
  async ({ text, place }) => {
    await withPlacement(
      {
        "home/skills/example/SKILL.md": "---\nname: example\ndescription: An example.\n---\n",
        "home/skills/example/agents/openai.yaml": text,
      },
      async (placement) => {
        await expect(
          requestFor(fresh(), PROFILE, { type: "user", text: "Hi." }, placement, {}),
        ).rejects.toThrow(`leaves ${place} empty; write the value or drop the key`);
      },
    );
  },
);

// The fence shows a link on the way to the configured root as the link it is, so the harness canonicalizes the root
// through it (`canonicalize_for_skill_identity`, `loader/host.rs`) and names it by the link's target under the claim.
test("a workspace whose .agents is a link inside the tree names its skill root by the link's target under the claim", async () => {
  await withPlacement(
    {
      "workspace/tools/skills/greet/SKILL.md": "---\nname: greet\ndescription: Greets.\n---\n",
      [`home/skills/.system/${MARKER}`]: FINGERPRINT,
    },
    async (placement) => {
      symlinkSync("tools", join(placement.workspace, ".agents"));
      const [, developer] = inputOf(
        await requestFor(fresh(), PROFILE, { type: "user", text: "Hi." }, placement, {}),
      );
      const lines = texts(developer)[0]?.split("\n") ?? [];

      expect(lines.filter((line) => line.startsWith("- `r"))).toEqual([
        `- \`r0\` = \`${placement.workspace}/tools/skills\``,
      ]);
      expect(lines.filter((line) => line.startsWith("- ") && line.includes("(file: "))).toEqual([
        "- greet: (file: r0/greet/SKILL.md)",
      ]);
    },
  );
});

// A root under a plugin marketplace's layout (`plugins/cache/<marketplace>/<plugin>/<version>/...`) whose version
// holds one listed skill takes the marketplace directory as its alias root (`host_aliases.rs`), so two such roots
// share one alias and each skill's path runs from the marketplace; a version with two listed skills keeps its root.
test("singleton plugin versions share the marketplace directory as their alias root, and a version with two skills keeps its own", async () => {
  await withPlacement({}, async (placement) => {
    const marketplace = join(dirname(placement.home), "plugins", "cache", "openai-curated");
    const github = join(marketplace, "github", "hash123");
    const slack = join(marketplace, "slack", "hash456");
    for (const [path, text] of [
      [join(github, "skills", ".system", MARKER), FINGERPRINT],
      [
        join(github, "skills", "github", "SKILL.md"),
        "---\nname: github\ndescription: GitHub.\n---\n",
      ],
      [
        join(slack, ".agents", "skills", "slack", "SKILL.md"),
        "---\nname: slack\ndescription: Slack.\n---\n",
      ],
    ] as const) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    const shared = { ...placement, home: github, userHome: slack };
    const [, developer] = inputOf(
      await requestFor(fresh(), PROFILE, { type: "user", text: "Hi." }, shared, {}),
    );
    const lines = texts(developer)[0]?.split("\n") ?? [];

    expect(lines.filter((line) => line.startsWith("- `r"))).toEqual([
      `- \`r0\` = \`${marketplace}\``,
    ]);
    expect(lines.filter((line) => line.startsWith("- ") && line.includes("(file: "))).toEqual([
      "- github: (file: r0/github/hash123/skills/github/SKILL.md)",
      "- slack: (file: r0/slack/hash456/.agents/skills/slack/SKILL.md)",
    ]);

    // The control: a second listed skill under the github version keeps that root as its own alias root.
    mkdirSync(join(github, "skills", "other"), { recursive: true });
    writeFileSync(
      join(github, "skills", "other", "SKILL.md"),
      "---\nname: other\ndescription: Other.\n---\n",
    );
    const [, again] = inputOf(
      await requestFor(fresh(), PROFILE, { type: "user", text: "Hi." }, shared, {}),
    );
    const control = texts(again)[0]?.split("\n") ?? [];

    expect(control.filter((line) => line.startsWith("- `r"))).toEqual([
      `- \`r0\` = \`${github}/skills\``,
      `- \`r1\` = \`${marketplace}\``,
    ]);
    expect(control.filter((line) => line.startsWith("- ") && line.includes("(file: "))).toEqual([
      "- github: (file: r0/github/SKILL.md)",
      "- other: (file: r0/other/SKILL.md)",
      "- slack: (file: r1/slack/hash456/.agents/skills/slack/SKILL.md)",
    ]);
  });
});

// The alias order is the order roots with any skill reach their canonical paths, hidden skills counted: a user root
// holding one hidden skill fixes its canonical path first, and the system root linked to it shares that place, so
// its visible skill takes r0 ahead of the user home's.
test("a user root whose only skill is hidden keeps its canonical root first in the alias order for the system root linked to it", async () => {
  await withPlacement(
    {
      [`home/skills/${MARKER}`]: FINGERPRINT,
      "home/skills/quiet/SKILL.md": "---\nname: quiet\ndescription: Hidden.\n---\n",
      "home/skills/quiet/agents/openai.yaml": HIDING,
      "home/skills/example/SKILL.md": "---\nname: example\ndescription: Served to chatgpt.\n---\n",
      "home/skills/.policy/openai.yaml": "policy:\n  products:\n    - chatgpt\n",
      "user-home/.agents/skills/tide/SKILL.md": "---\nname: tide\ndescription: Turns.\n---\n",
    },
    async (placement) => {
      symlinkSync(".", join(placement.home, "skills", ".system"));
      symlinkSync(join("..", ".policy"), join(placement.home, "skills", "example", "agents"));
      const [, developer] = inputOf(
        await requestFor(fresh(), PROFILE, { type: "user", text: "Hi." }, placement, {}),
      );
      const lines = texts(developer)[0]?.split("\n") ?? [];

      expect(lines.filter((line) => line.startsWith("- `r"))).toEqual([
        `- \`r0\` = \`${placement.home}/skills\``,
        `- \`r1\` = \`${placement.userHome}/.agents/skills\``,
      ]);
      expect(lines.filter((line) => line.startsWith("- ") && line.includes("(file: "))).toEqual([
        "- example: (file: r0/example/SKILL.md)",
        "- tide: (file: r1/tide/SKILL.md)",
      ]);
    },
  );
});

// The installed set's names are written into synthetic frontmatter as quoted scalars, so a name the YAML would read
// otherwise (a comment mark, a null, a flow indicator) lists as the probe measured it.
test("an installed name the YAML would read otherwise is written quoted and listed as measured", async () => {
  const planted = setInUnsafe(
    PROFILE,
    ["exemplars", "installed_skills", "payload", 1, "name"],
    "skill #creator",
  );

  await withPlacement({ "home/skills/.keep": "" }, async (placement) => {
    const [, developer] = inputOf(
      await requestFor(fresh(), planted, { type: "user", text: "Hi." }, placement, {}),
    );
    const lines = texts(developer)[0]?.split("\n") ?? [];

    expect(lines.filter((line) => line.startsWith("- ") && line.includes("(file: "))).toEqual([
      "- skill #creator: (file: r0/skill-creator/SKILL.md)",
    ]);
  });
});

// Codex reads a root's identity through `canonicalize_for_skill_identity`, which falls back to the path as given on
// any error (`loader/host.rs`); where `skills` under the home is a regular file its system-skill install fails
// (`host_service.rs`) and a walk error is an empty discovery (`loader/discovery.rs`): such a root lists nothing and
// refuses nothing, where an absent home root alone lists the system skills a first run installs. A placement with
// nothing to list sends no listing at all: Codex renders no fragment for a catalog without an entry
// (`PreparedSkillCatalog::render`, `render_dedup.rs`), so the developer item opens on the permissions block.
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
      const block = texts(inputOf(request)[1]).find((text) =>
        text.startsWith("<skills_instructions>"),
      );

      expect(block !== undefined).toBe(roots > 0);
      expect((block ?? "").match(/^- `r\d+` = /gm) ?? []).toHaveLength(roots);
      expect((block ?? "").includes("- skill-creator: (file: r0/skill-creator/SKILL.md)")).toBe(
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
