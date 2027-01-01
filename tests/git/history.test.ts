// The recent commits the reader composes, held against `git log --no-show-signature --no-color --oneline
// --encoding=none -n 5` on repositories git itself builds: the subject's folding in git's own sense of whitespace,
// the abbreviation at git's default, under core.abbrev in git's integer grammar, its growth on a prefix collision
// and past the packed-object threshold, a linked worktree, an unborn branch; and the states the reader names and
// refuses. git is the oracle: the harness prints its output.
import { expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitConfiguration } from "../../src/git/config.ts";
import { type HistoryOutcome, recentCommits } from "../../src/git/history.ts";
import { repositoryAt } from "../../src/git/repository.ts";
import { CHILD_CAP, scaled } from "../helpers/host/constants.ts";
import { committedRepository, git, gitEnv } from "../helpers/host/git.ts";

setDefaultTimeout(CHILD_CAP);

const REPOSITORY_CAP = scaled(60_000);
const COUNT = 5;
// Packed objects past this count move git's automatic abbreviation from seven digits to eight.
const EIGHT_DIGIT_OBJECTS = 2 ** 14;

// git's own oneline log at `tree` under `home`, as the harness reads it.
function gitLog(tree: string, home: string): string[] {
  const printed = execFileSync(
    "git",
    [
      "log",
      "--no-show-signature",
      "--no-color",
      "--oneline",
      "--encoding=none",
      "-n",
      String(COUNT),
    ],
    { cwd: tree, env: gitEnv(home), encoding: "utf8" },
  );

  return printed === "" ? [] : printed.replace(/\n$/, "").split("\n");
}

async function read(tree: string, home: string): Promise<HistoryOutcome> {
  const repository = repositoryAt(tree);
  if (repository === undefined) throw new Error(`no repository at ${tree}`);

  return recentCommits(repository, gitConfiguration(repository, home, undefined, []), COUNT);
}

async function lines(tree: string, home: string): Promise<readonly string[]> {
  const outcome = await read(tree, home);
  if (outcome.kind !== "lines") throw new Error(`${tree}: ${JSON.stringify(outcome)}`);

  return outcome.lines;
}

async function refusal(tree: string, home: string): Promise<string> {
  const outcome = await read(tree, home);
  if (outcome.kind !== "refused") throw new Error(`not refused: ${JSON.stringify(outcome)}`);

  return outcome.state;
}

test(
  [
    "the last five commits read as git prints them: the newest first, a multi-line subject folded,",
    "trailing ASCII whitespace cut and a no-break space kept, a vertical tab, a form feed, and an inner",
    "carriage return kept as stored, a body left out, a non-ASCII subject as stored, more than five cut",
    "to five, an unborn branch none",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-log-"));
    const home = scratch.path;
    const tree = committedRepository(home);
    expect(await lines(tree, home)).toEqual(gitLog(tree, home));
    expect(await lines(tree, home)).toEqual(["74d0105 add notes"]);

    const subjects = [
      "second line\nof the subject  \n\nthe body\n",
      "se\u00f1or",
      "   \nleading blank lines\n",
      "kept\u00a0",
      "fifth",
    ];
    const stored = ["vert\u000bnext", "first \u000clater", "head\rmid", "tail \t \n\nbody"];
    for (const [index, subject] of stored.entries()) {
      git(
        tree,
        home,
        ["commit", "-q", "--allow-empty", "--cleanup=verbatim", "-m", subject],
        `2026-01-1${index}T10:00:00Z`,
      );
    }
    expect(await lines(tree, home)).toEqual(gitLog(tree, home));
    expect((await lines(tree, home)).map((line) => line.slice(line.indexOf(" ") + 1))).toEqual([
      "tail",
      "head\rmid",
      "first \u000clater",
      "vert\u000bnext",
      "add notes",
    ]);
    git(tree, home, ["reset", "-q", "--hard", `HEAD~${stored.length}`]);
    for (const [index, subject] of subjects.entries()) {
      writeFileSync(join(tree, "notes.txt"), `${index}\n`);
      git(
        tree,
        home,
        ["commit", "-q", "--cleanup=verbatim", "-am", subject],
        `2026-01-0${index + 2}T10:00:00Z`,
      );
    }
    expect(await lines(tree, home)).toEqual(gitLog(tree, home));
    expect((await lines(tree, home)).length).toBe(COUNT);
    expect((await lines(tree, home)).at(-1)).toMatch(/ second line of the subject$/);
    expect((await lines(tree, home)).at(-2)).toMatch(/ se\u00f1or$/);
    expect((await lines(tree, home)).at(-3)).toMatch(/ leading blank lines$/);
    expect((await lines(tree, home)).at(-4)).toMatch(/ kept\u00a0$/);

    const unborn = join(home, "unborn");
    mkdirSync(unborn);
    git(unborn, home, ["init", "-q", "-b", "main"]);
    expect(await lines(unborn, home)).toEqual([]);
  },
  REPOSITORY_CAP,
);

test(
  [
    "the abbreviation follows git's: seven in a small repository, longer where a prefix collides, the",
    "setting's length under core.abbrev read in git's integer grammar, the whole hash under an empty or",
    "false setting or one past the hash's length, one below four, past git's integers, or bare refused as",
    "git refuses it, eight past the packed-object threshold; a linked worktree reads its own HEAD",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-abbrev-"));
    const home = scratch.path;
    const tree = committedRepository(home);
    expect(await lines(tree, home)).toEqual(gitLog(tree, home));
    expect((await lines(tree, home))[0]?.indexOf(" ")).toBe(7);

    // A blob whose id shares the commit's first four digits, found in this process and written by git, so under
    // core.abbrev=4 the commit's abbreviation grows past the setting as git's does.
    const head = git(tree, home, ["rev-parse", "HEAD"]);
    const prefix = head.slice(0, 4);
    let colliding: string | undefined;
    for (let attempt = 0; attempt < 2_000_000 && colliding === undefined; attempt += 1) {
      const text = `collision ${attempt}\n`;
      const id = createHash("sha1").update(`blob ${text.length}\0${text}`).digest("hex");
      if (id.startsWith(prefix) && id !== head) colliding = text;
    }
    if (colliding === undefined) throw new Error("no colliding blob found");
    execFileSync("git", ["hash-object", "-w", "--stdin"], {
      cwd: tree,
      env: gitEnv(home),
      input: colliding,
    });
    git(tree, home, ["config", "core.abbrev", "4"]);
    expect(await lines(tree, home)).toEqual(gitLog(tree, home));
    expect((await lines(tree, home))[0]?.indexOf(" ")).toBeGreaterThan(4);

    for (const setting of ["12", "010", "0x8", "", "no", "64", "1k"]) {
      git(tree, home, ["config", "core.abbrev", setting]);
      expect([setting, await lines(tree, home)]).toEqual([setting, gitLog(tree, home)]);
    }
    expect((await lines(tree, home))[0]?.indexOf(" ")).toBe(40);
    for (const setting of ["3", "0", "-1", "true", "2g"]) {
      git(tree, home, ["config", "core.abbrev", setting]);
      expect(() => gitLog(tree, home)).toThrow();
      expect([setting, await refusal(tree, home)]).toEqual([
        setting,
        expect.stringMatching(/core\.abbrev/),
      ]);
    }
    git(tree, home, ["config", "--unset", "core.abbrev"]);
    appendFileSync(join(tree, ".git", "config"), "[core]\n\tabbrev\n");
    expect(() => gitLog(tree, home)).toThrow();
    expect(await refusal(tree, home)).toMatch(/core\.abbrev has no value/);
    writeFileSync(
      join(tree, ".git", "config"),
      readFileSync(join(tree, ".git", "config"), "utf8").replace("[core]\n\tabbrev\n", ""),
    );

    git(tree, home, ["repack", "-a", "-d", "-q"]);
    expect(await lines(tree, home)).toEqual(gitLog(tree, home));
    expect((await lines(tree, home))[0]?.indexOf(" ")).toBe(7);

    // One commit of as many distinct blobs as the threshold asks, streamed to git's fast-import, then packed.
    const stream = [
      "commit refs/heads/main",
      "committer Example User <example-user@example.com> 1767348000 +0000",
      "data 4",
      "many",
      "from refs/heads/main^0",
      ...Array.from({ length: EIGHT_DIGIT_OBJECTS }, (_entry, index) => {
        const text = `blob ${index}\n`;

        return `M 100644 inline many/${index}.txt\ndata ${text.length}\n${text}`;
      }),
      "",
    ].join("\n");
    execFileSync("git", ["fast-import", "--quiet"], {
      cwd: tree,
      env: gitEnv(home),
      input: stream,
    });
    git(tree, home, ["repack", "-a", "-d", "-q"]);
    expect(await lines(tree, home)).toEqual(gitLog(tree, home));
    expect((await lines(tree, home))[0]?.indexOf(" ")).toBe(8);

    const linked = join(home, "linked");
    git(tree, home, ["worktree", "add", "-q", "-b", "side", linked]);
    writeFileSync(join(linked, "notes.txt"), "side\n");
    git(linked, home, ["commit", "-q", "-am", "on the side"], "2026-01-05T10:00:00Z");
    expect(await lines(linked, home)).toEqual(gitLog(linked, home));
    expect(await lines(tree, home)).toEqual(gitLog(tree, home));
    expect((await lines(linked, home))[0]).toMatch(/ on the side$/);
  },
  REPOSITORY_CAP,
);

test(
  "the states the reader names are refused: a decoration setting, a commit declaring an encoding, a replacement ref, a grafts file, an alternate object store, a multi-pack index",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-log-refused-"));
    const home = scratch.path;
    const tree = committedRepository(home);

    git(tree, home, ["config", "log.decorate", "short"]);
    expect(gitLog(tree, home)[0]).toContain("(HEAD -> main)");
    expect(await refusal(tree, home)).toMatch(/log\.decorate/);
    git(tree, home, ["config", "log.decorate", "auto"]);
    expect(await lines(tree, home)).toEqual(gitLog(tree, home));
    // A boolean git reads as false decorates nothing, in each of its spellings.
    for (const spelling of ["", "00", " 0", "off"]) {
      git(tree, home, ["config", "log.decorate", spelling]);
      expect([spelling, await lines(tree, home)]).toEqual([spelling, gitLog(tree, home)]);
    }
    git(tree, home, ["config", "--unset", "log.decorate"]);

    // A message holding bytes outside UTF-8 prints as stored under git (`--encoding=none`), which this reader
    // cannot carry; the object is written raw, since commit-tree re-encodes such a message.
    const before = git(tree, home, ["rev-parse", "HEAD"]);
    const head = git(tree, home, ["cat-file", "commit", "HEAD"]);
    const object = Buffer.concat([
      Buffer.from(`${head.slice(0, head.lastIndexOf("\n") + 1)}`, "utf8"),
      Buffer.from([0x62, 0x61, 0x64, 0xff, 0x0a]),
    ]);
    const rewritten = execFileSync("git", ["hash-object", "-t", "commit", "-w", "--stdin"], {
      cwd: tree,
      env: gitEnv(home),
      input: object,
      encoding: "utf8",
    }).trim();
    git(tree, home, ["update-ref", "refs/heads/main", rewritten]);
    expect(gitLog(tree, home)[0]).toContain("bad");
    expect(await refusal(tree, home)).toMatch(/outside UTF-8/);
    git(tree, home, ["update-ref", "refs/heads/main", before]);

    git(
      tree,
      home,
      ["-c", "i18n.commitEncoding=ISO-8859-1", "commit", "-q", "--allow-empty", "-m", "encoded"],
      "2026-01-02T10:00:00Z",
    );
    expect(await refusal(tree, home)).toMatch(/declares an encoding/);
    git(tree, home, ["reset", "-q", "--hard", "HEAD~1"]);

    writeFileSync(join(tree, "notes.txt"), "next\n");
    git(tree, home, ["commit", "-q", "-am", "next"], "2026-01-02T10:00:00Z");
    git(tree, home, ["replace", "HEAD", "HEAD^"]);
    expect(gitLog(tree, home).length).toBe(1);
    expect(await refusal(tree, home)).toMatch(/replacement ref/);
    git(tree, home, ["replace", "-d", git(tree, home, ["rev-parse", "HEAD"])]);
    expect(await lines(tree, home)).toEqual(gitLog(tree, home));

    writeFileSync(
      join(tree, ".git", "info", "grafts"),
      `${git(tree, home, ["rev-parse", "HEAD"])}\n`,
    );
    expect(gitLog(tree, home).length).toBe(1);
    expect(await refusal(tree, home)).toMatch(/grafts file/);
    rmSync(join(tree, ".git", "info", "grafts"));
    expect(await lines(tree, home)).toEqual(gitLog(tree, home));

    git(tree, home, ["repack", "-a", "-d", "-q"]);
    git(tree, home, ["multi-pack-index", "write"]);
    expect(await refusal(tree, home)).toMatch(/multi-pack index/);
    rmSync(join(tree, ".git", "objects", "pack", "multi-pack-index"), { force: true });
    expect(await lines(tree, home)).toEqual(gitLog(tree, home));

    writeFileSync(
      join(tree, ".git", "objects", "info", "alternates"),
      `${join(home, "elsewhere", "objects")}\n`,
    );
    expect(await refusal(tree, home)).toMatch(/alternate object store/);
  },
  REPOSITORY_CAP,
);

test(
  [
    "HEAD's object is read from the files and the object store is checked: a pack index of version 1 and an",
    "entry that is no object in a fan-out directory refuse by name, a loose ref in upper case reads, a branch",
    "named with the refs/heads/ prefix beside an unborn one leaves it unborn",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-log-store-"));
    const home = scratch.path;
    const packed = committedRepository(home, "packed");
    git(packed, home, ["config", "pack.indexVersion", "1"]);
    git(packed, home, ["repack", "-adq"]);
    expect(gitLog(packed, home).length).toBe(1);
    expect(await refusal(packed, home)).toMatch(/pack index/);

    const strayed = committedRepository(home, "strayed");
    const oid = git(strayed, home, ["rev-parse", "HEAD"]);
    writeFileSync(join(strayed, ".git", "objects", oid.slice(0, 2), `${oid.slice(2, 7)}.tmp`), "");
    expect(gitLog(strayed, home)).toEqual([`${oid.slice(0, 7)} add notes`]);
    expect(await refusal(strayed, home)).toMatch(/no object/);

    const spelled = committedRepository(home, "spelled");
    const ref = join(spelled, ".git", "refs", "heads", "main");
    writeFileSync(ref, `${readFileSync(ref, "utf8").trim().toUpperCase()}\n`);
    expect(await lines(spelled, home)).toEqual(gitLog(spelled, home));

    const prefixed = committedRepository(home, "prefixed");
    git(prefixed, home, ["branch", "refs/heads/test", "main"]);
    git(prefixed, home, ["symbolic-ref", "HEAD", "refs/heads/test"]);
    // git's log fails on the unborn branch, where the harness prints no commits; the reader reads none.
    expect(() => gitLog(prefixed, home)).toThrow();
    expect(await lines(prefixed, home)).toEqual([]);
  },
  REPOSITORY_CAP,
);

// A sha256 repository's ids are 64 hex digits: a detached HEAD there was read to its first 40 (the reader's id
// grammar) and handed to the library's log, whose NotFoundError left the reader as a crash where the status reader
// refused by name; the derive then wraps the refusal as an unmeasured block. The format is the repository's, not the
// extension's alone: a sha1 repository declaring sha256 under no format version logs in sha1 under git, which
// reads the version as no format at all; under version 1 git reads sha256 and the repository is broken.
test(
  "a repository under the sha256 object format is refused by name, its detached HEAD never handed to the library; a sha1 repository declaring it under no format version reads as git reads it",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-log-sha256-"));
    const home = scratch.path;
    const tree = join(home, "work");
    git(home, home, ["init", "-q", "-b", "main", "--object-format=sha256", tree]);
    git(tree, home, ["commit", "-q", "--allow-empty", "-m", "empty"]);
    git(tree, home, ["checkout", "-q", "--detach"]);
    expect(gitLog(tree, home)).toHaveLength(1);

    expect(await refusal(tree, home)).toMatch(/object format is not sha1/);

    const declared = committedRepository(home, "declared");
    const settings =
      "[core]\n\tbare = false\n\tfilemode = true\n[extensions]\n\tobjectFormat = sha256\n";
    writeFileSync(join(declared, ".git", "config"), settings);
    expect(await lines(declared, home)).toEqual(gitLog(declared, home));
    writeFileSync(
      join(declared, ".git", "config"),
      settings.replace("[core]\n", "[core]\n\trepositoryformatversion = 1\n"),
    );
    expect(() => gitLog(declared, home)).toThrow();
    expect(await refusal(declared, home)).toMatch(/object format is not sha1/);
  },
  REPOSITORY_CAP,
);
