// Picking the wrong rollout would convert or resume another thread without a word: the id must select among
// several, one alone must be found without an id, and more than one without an id must stop and say so. An id
// with no rollout must locate to a path that is not there, since the launcher's seed and the profile build's
// snapshot before a first turn test the located path's existence, as they do for every store.
import { expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { files, lay, locate, pick } from "../../../../src/harnesses/codex/session/locate.ts";
import { readSession } from "../../../../src/harnesses/codex/session/read.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { FIXTURES } from "../harness/fixtures.ts";

setDefaultTimeout(STORE_CAP);

const FIRST = "00000000-0000-4000-8000-000000000001";
const SECOND = "00000000-0000-4000-8000-000000000002";
const UNKNOWN = "00000000-0000-4000-8000-000000000009";

// A home with one rollout per id, owned by the scope that runs `run`: made inside it and removed on every exit,
// so a failed file write leaves nothing behind.
function withHome<T>(ids: readonly string[], run: (home: string) => T): T {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-locate-"));

  for (const [index, id] of ids.entries()) {
    const day = join(home.path, "sessions", "2026", "03", `0${index + 1}`);
    mkdirSync(day, { recursive: true });
    writeFileSync(join(day, `rollout-2026-03-0${index + 1}T09-00-00-${id}.jsonl`), "");
    writeFileSync(join(day, "notes.txt"), "");
  }

  return run(home.path);
}

test("an id selects its rollout among several, by the id in the file name; an id with none locates to the absent path its seed would take", () => {
  withHome([FIRST, SECOND], (home) => {
    expect(locate(home, SECOND)).toBe(
      join(home, "sessions", "2026", "03", "02", `rollout-2026-03-02T09-00-00-${SECOND}.jsonl`),
    );

    const absent = locate(home, UNKNOWN);
    expect(existsSync(absent)).toBe(false);
  });
});

// Codex resolves a named thread among the active sessions and reads archived storage on a miss alone
// (`thread_rollout_resolver.rs`): a locate reading the active tree alone would seed a new thread over an archived
// history, and one reading both as one tree would resume an archived file over the active one.
test("an id the active sessions hold none of locates among the archived sessions; an archived file is passed over while an active one holds the thread", () => {
  withHome([FIRST], (home) => {
    const archived = join(home, "archived_sessions", "2026", "03", "05");
    mkdirSync(archived, { recursive: true });
    const second = join(archived, `rollout-2026-03-05T09-00-00-${SECOND}.jsonl`);
    const firstLater = join(archived, `rollout-2026-03-05T09-00-00-${FIRST}.jsonl`);
    writeFileSync(second, "");
    writeFileSync(firstLater, "");

    expect(locate(home, SECOND)).toBe(second);
    expect(files(home, SECOND)).toEqual([second]);
    expect(locate(home, FIRST)).toBe(
      join(home, "sessions", "2026", "03", "01", `rollout-2026-03-01T09-00-00-${FIRST}.jsonl`),
    );
    expect(files(home, FIRST)).toHaveLength(1);
    expect(existsSync(locate(home, UNKNOWN))).toBe(false);
  });
});

test("without an id, one thread is found and two are refused with the count", () => {
  withHome([FIRST], (one) => {
    withHome([FIRST, SECOND], (two) => {
      expect(locate(one)).toContain(FIRST);
      expect(() => locate(two)).toThrow("2 threads under");
      expect(() => locate(join(one, "sessions", "2026"))).toThrow();
    });
  });
});

// A dropped rollout keeps its own name and day when the name is a rollout name carrying its id; a copy under any
// other name lands under the UTC day of its session_meta timestamp with a fresh name, and `pick` finds either.
test("lay puts a raw rollout under its own day and name, or freshly named under its session_meta day (an unlistable name included), where pick and read find it; a file with no session_meta or a non-UUID id is refused", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-lay-"));
  const named = join(scratch.path, `rollout-2026-03-05T10-00-00-${FIRST}.jsonl`);
  copyFileSync(join(FIXTURES, "text-turn.jsonl"), named);
  const kept = join(scratch.path, "kept");
  const fresh = join(scratch.path, "fresh");

  await lay(named, kept);
  await lay(join(FIXTURES, "text-turn.jsonl"), fresh);

  expect(locate(kept)).toBe(join(kept, "sessions", "2026", "03", "05", basename(named)));
  expect(locate(fresh)).toBe(
    join(fresh, "sessions", "2026", "03", "04", `rollout-2026-03-04T09-00-00-${FIRST}.jsonl`),
  );
  const read = await readSession(fresh, FIRST);
  expect(read?.trajectory.trajectories[0]?.steps.length).toBeGreaterThan(0);

  const unlistable = join(scratch.path, `rollout-2026-03-05T10-00-60-${FIRST}.jsonl`);
  copyFileSync(join(FIXTURES, "text-turn.jsonl"), unlistable);
  const relisted = join(scratch.path, "relisted");
  await lay(unlistable, relisted);
  expect(locate(relisted)).toBe(
    join(relisted, "sessions", "2026", "03", "04", `rollout-2026-03-04T09-00-00-${FIRST}.jsonl`),
  );

  const misnamed = join(scratch.path, "misnamed.jsonl");
  writeFileSync(
    misnamed,
    `${JSON.stringify({
      timestamp: "2026-03-04T09:00:00.000Z",
      ordinal: 0,
      type: "session_meta",
      payload: { id: "example", timestamp: "2026-03-04T09:00:00.000Z" },
    })}\n`,
  );
  await expect(lay(misnamed, join(scratch.path, "misnamed-home"))).rejects.toThrow("no UUID");

  const bare = join(scratch.path, "notes.jsonl");
  writeFileSync(bare, '{"timestamp":"2026-03-04T09:00:00.000Z","type":"event_msg","payload":{}}\n');
  await expect(lay(bare, join(scratch.path, "bare"))).rejects.toThrow("session_meta");
  expect(existsSync(join(scratch.path, "bare", "sessions"))).toBe(false);
});

// A reverted session's history continues from another rollout, which lay does not follow: laying its own file
// alone would read back a session short of the turns it kept, so both marks of one are refused before anything lands.
test("lay refuses a reverted session's rollout by its name's rollout id and by its session_meta's history_base, and lays nothing", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-reverted-"));
  const byName = join(scratch.path, `rollout-2026-03-05T10-00-00-${FIRST}_${SECOND}.jsonl`);
  copyFileSync(join(FIXTURES, "text-turn.jsonl"), byName);
  const byMeta = join(scratch.path, `rollout-2026-03-05T10-00-00-${FIRST}.jsonl`);
  writeFileSync(
    byMeta,
    `${JSON.stringify({
      timestamp: "2026-03-05T10:00:00.000Z",
      type: "session_meta",
      payload: {
        id: FIRST,
        timestamp: "2026-03-05T10:00:00.000Z",
        history_base: { rollout_id: SECOND, ordinal: 2 },
      },
    })}\n`,
  );

  await expect(lay(byName, join(scratch.path, "by-name"))).rejects.toThrow("rollout id after");
  await expect(lay(byMeta, join(scratch.path, "by-meta"))).rejects.toThrow("history_base");
  expect(existsSync(join(scratch.path, "by-name", "sessions"))).toBe(false);
  expect(existsSync(join(scratch.path, "by-meta", "sessions"))).toBe(false);
});

// Codex names a reverted thread's rollout `rollout-<stamp>-<thread id>_<rollout id>.jsonl` and resumes the thread
// at its newest rollout by the name's stamp, then by the rollout id when two share a second
// (`find_thread_path_by_id_from_filenames` in list.rs at the tag): a locate that passed the two-id form over, or
// took the first by path, would resume the base and lose the revert.
const ROLLOUT_A = "00000000-0000-7000-8000-00000000000a";
const ROLLOUT_B = "00000000-0000-7000-8000-00000000000b";
// A thread id with hex letters, so its upper-case spelling differs from its lower-case one.
const LETTERED = "0000000a-000b-4000-8000-0000000000cd";

function laid(home: string, day: string, name: string): string {
  const dir = join(home, "sessions", "2026", "03", day);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), "");

  return join(dir, name);
}

test("a thread's rollouts are its one-id and two-id names by stamp, the newest located, a tie by stamp broken by the rollout id, and the home's one thread picked across its files", () => {
  withHome([], (home) => {
    const first = laid(home, "01", `rollout-2026-03-01T09-00-00-${FIRST}.jsonl`);
    const newest = laid(home, "02", `rollout-2026-03-02T09-00-00-${FIRST}_${ROLLOUT_A}.jsonl`);
    const older = laid(home, "02", `rollout-2026-03-01T10-00-00-${FIRST}_${ROLLOUT_B}.jsonl`);

    expect(files(home, FIRST)).toEqual([first, older, newest]);
    expect(locate(home, FIRST)).toBe(newest);
    expect(locate(home)).toBe(newest);
    expect(pick(home)).toBe(FIRST);
    expect(files(home, SECOND)).toEqual([]);
  });
  withHome([], (home) => {
    const a = laid(home, "01", `rollout-2026-03-01T09-00-00-${FIRST}_${ROLLOUT_A}.jsonl`);
    const b = laid(home, "01", `rollout-2026-03-01T09-00-00-${FIRST}_${ROLLOUT_B}.jsonl`);

    expect(files(home, FIRST)).toEqual([a, b]);
    expect(locate(home, FIRST)).toBe(b);
  });
});

// Codex parses a name's two ids through its UUID parser (`ThreadId::from_string`), which takes upper-case hex, and
// compares the parsed ids: a locate reading lower-case alone would pass a newer file over in silence and resume
// the older history, and refuse an id given in upper case.
test("a name whose ids are spelled in upper case is the thread's, ranked by its parsed rollout id, and an id given in upper case locates it", () => {
  withHome([], (home) => {
    const older = laid(home, "01", `rollout-2026-03-01T09-00-00-${LETTERED}.jsonl`);
    const newer = laid(
      home,
      "02",
      `rollout-2026-03-02T09-00-00-${LETTERED.toUpperCase()}_${ROLLOUT_A.toUpperCase()}.jsonl`,
    );

    expect(files(home, LETTERED)).toEqual([older, newer]);
    expect(locate(home, LETTERED)).toBe(newer);
    expect(locate(home, LETTERED.toUpperCase())).toBe(newer);
    expect(pick(home)).toBe(LETTERED);
  });
  // Two files of one second whose suffixes' raw spellings sort the other way round from their parsed ids: the
  // upper-case `B` sorts before the lower-case `a` as text, after it as a UUID, which is how Codex ranks them.
  withHome([], (home) => {
    const lower = laid(home, "01", `rollout-2026-03-01T09-00-00-${LETTERED}_${ROLLOUT_A}.jsonl`);
    const upper = laid(
      home,
      "01",
      `rollout-2026-03-01T09-00-00-${LETTERED}_${ROLLOUT_B.toUpperCase()}.jsonl`,
    );

    expect(files(home, LETTERED)).toEqual([lower, upper]);
    expect(locate(home, LETTERED)).toBe(upper);
  });
});

// Codex lists a compressed rollout (`.jsonl.zst`) as a candidate, passing it over only beside its own plain file,
// and parses a name's stamp as a calendar time, listing none it cannot (compression.rs, rollout_file_name.rs): a
// locate that skipped every compressed name would resume an older plain file in silence, and one that ranked an
// impossible stamp would pick a file Codex never lists.
test("a compressed newest rollout is refused by name, one beside its plain file is passed over, and a name with an impossible stamp is not listed", () => {
  withHome([], (home) => {
    const plain = laid(home, "01", `rollout-2026-03-01T09-00-00-${FIRST}.jsonl`);
    laid(home, "01", `rollout-2026-03-01T09-00-00-${FIRST}.jsonl.zst`);
    laid(home, "01", `rollout-2026-13-01T09-00-00-${FIRST}_${ROLLOUT_B}.jsonl`);

    expect(files(home, FIRST)).toEqual([plain]);
    expect(locate(home, FIRST)).toBe(plain);

    const compressed = laid(
      home,
      "02",
      `rollout-2026-03-02T09-00-00-${FIRST}_${ROLLOUT_A}.jsonl.zst`,
    );
    expect(files(home, FIRST)).toEqual([plain, compressed]);
    expect(() => locate(home, FIRST)).toThrow(".jsonl.zst");
    expect(() => locate(home)).toThrow(".jsonl.zst");
  });
});
