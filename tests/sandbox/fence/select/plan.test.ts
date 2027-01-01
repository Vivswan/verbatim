// The root plan is the one place a fenced run decides how the laid tree shows at the claimed path. A plan that put
// a tmpfs over a directory the host's root provides, bound a tree the claim covers, or left a needed tree under the
// covered entry unbound would break the run inside the fence while the network control still passed. The bundle is
// the mounts' alone and no needed tree; the claim over the package root is pinned where the table is made.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempDisposableSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, sep } from "node:path";
import type { Rebind } from "../../../../src/harnesses/contract/records/records.ts";
import {
  AT_FRESH_ROOT,
  CROSSES_CLAIM,
  LINK_OUTSIDE,
  mountTable,
  onOneLine,
  type PlanInput,
  type PlannedWorkspace,
  placementMounts,
  planFor,
  remadeTable,
  treesFor,
} from "../../../../src/sandbox/fence/select/plan.ts";
import type {
  FenceMounts,
  PlanMount,
  RootPlan,
} from "../../../../src/sandbox/fence/select/records.ts";
import { within } from "../../../../src/shared/fs.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { onPath, withVariable } from "../../../helpers/host/env.ts";
import { CLAIMABLE, OUTSIDE_ENTRY } from "../../process/fixtures.ts";

setDefaultTimeout(STORE_CAP);

// The top-level entry the scratch trees stand under, read canonical (a TMPDIR behind a link, /var/tmp, /private), so
// a claim beside them has the fence make the same entry fresh.
const ENTRY = `${sep}${realpathSync(tmpdir()).split(sep)[1]}`;
const LINKED_ROOT = join(ENTRY, "verbatim-sandbox-abc");
const LINKED_TREE = `${LINKED_ROOT}/workspace`;
const LINKED_BIND = { kind: "bind", tree: LINKED_TREE } as const;
const LINKED_CLAIM = join(ENTRY, "example", "project");
// An entry other than the scratch's, which a fence making the scratch's entry fresh leaves to the host's tree: the
// tests that contrast a made entry with the host's name a claim under it, and their fixtures beside it.
const OUTSIDE_HOME = ENTRY === "/home" ? "/srv" : "/home";
const OUTSIDE_CLAIM = join(OUTSIDE_HOME, "example", "project");
// The hand-written fixtures of the plain tests stand under their own entries, apart from the scratch's.
const ROOT = "/tmp/verbatim-sandbox-abc";
const TREE = `${ROOT}/workspace`;
const BIND = { kind: "bind", tree: TREE } as const;
const NEEDED = [ROOT, "/opt/harness", "/home/user/.cache/verbatim", "/home/user/.bun/bin/bun"];
// The bundle of the no-plan tables, outside every entry a fence makes fresh.
const BUNDLE = { from: "/opt/verbatim", at: `${ROOT}/package` };
// A PATH with nothing under /tmp, so the no-plan table under bwrap holds the mounts a test names alone.
const PLAIN_PATH = "/usr/bin";

/** The no-plan table of `fence` over `configured` and the `writable` trees alone, with nothing else of this host's under a fresh entry. */
function bareTable(
  fence: "bwrap" | "unshare",
  configured: readonly Rebind[],
  writable: readonly string[] = [],
): Promise<PlanMount[]> {
  const mounts: FenceMounts = { writable, readOnly: [], configured, bundle: BUNDLE };

  return onPath(PLAIN_PATH, async () => remadeTable(fence, mounts));
}

// The link tests spell their configured paths as this host has them, under the claim's entry (the scratch sits
// under the temp directory, the claim under its top-level entry): a configured spelling is a host path whose real
// place the launcher's walk reached, and the plan reads this host only to see whether one bound tree shows another's
// place, never a link's text.

/** A scratch tree of links, laid under the temp directory: `docs/current` reaching the archive beside it, `archive/latest` reaching the release beside that. */
function linkedScratch(dir: string): { docs: string; archive: string; release: string } {
  const root = realpathSync(dir);
  const docs = join(root, "docs");
  const archive = join(root, "archive");
  const release = join(root, "release");
  mkdirSync(docs);
  mkdirSync(archive);
  mkdirSync(release);
  symlinkSync(join("..", "archive"), join(docs, "current"));
  symlinkSync(join("..", "release"), join(archive, "latest"));

  return { docs, archive, release };
}

// The overlap a plain path refuses is refused through a link too: a tree whose real place the claim covers (an
// npm launcher's package linked into a store under the project) would otherwise be dropped on its way to its real
// place, silently, and one whose real place holds the claim would be rebound over it.
test.skipIf(!CLAIMABLE)(
  "a tree reaching the claim's inside or an ancestor of it through a link is refused as a plain path there is",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const real = realpathSync(scratch.path);
    const claim = join(real, "project");
    const tools = join(real, "tools");
    mkdirSync(join(claim, "store", "pkg"), { recursive: true });
    mkdirSync(tools);
    symlinkSync(join("..", "project", "store", "pkg"), join(tools, "pkg"));
    symlinkSync("..", join(tools, "up"));

    expect(
      planFor({
        at: claim,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        readOnly: [join(tools, "pkg")],
        searched: [],
        configured: [],
        fresh: [],
      }),
    ).toEqual({
      refused: `it covers ${join(tools, "pkg")}`,
    });
    expect(
      planFor({
        at: claim,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT, join(tools, "up")],
        readOnly: [],
        searched: [],
        configured: [],
        fresh: [],
      }),
    ).toEqual({
      refused: `it is inside ${join(tools, "up")}`,
    });
  },
);

// A configured link the fence does not make (outside the fresh entry) is carried by the host's own tree, which the
// fence binds through; where its real place lies under the entry, the tmpfs would hide the target, so that place is
// bound: codex's compaction prompt linked from /opt into the user's home reads inside as it did on this host.
test.skipIf(!CLAIMABLE || OUTSIDE_ENTRY === undefined)(
  "a configured path outside the fresh entry: a link reaching a place under it has that place bound, the host's tree carrying the link; under a fence remaking that entry the link is refused and a file is bound at its spelling",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    using outside = mkdtempDisposableSync(join(OUTSIDE_ENTRY ?? sep, "verbatim-plan-test-"));
    const prompts = join(realpathSync(scratch.path), "user", "prompts");
    const file = join(prompts, "compact.md");
    const link = join(realpathSync(outside.path), "compact.md");
    mkdirSync(prompts, { recursive: true });
    writeFileSync(file, "");
    symlinkSync(file, link);
    const configured: Rebind[] = [{ from: file, at: link }];
    const input = {
      at: LINKED_CLAIM,
      workspace: LINKED_BIND,
      root: LINKED_ROOT,
      needed: [LINKED_ROOT],
    };

    expect(plan({ ...input, configured })).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: file, at: file, readOnly: true },
      ],
    });
    // bwrap remakes /dev, so nothing of the host's stands under it inside: the link there is one no tree carries,
    // and a plain file there is bound at its spelling, as under the claim's entry.
    const remade = treesFor("bwrap", { writable: [], readOnly: [], configured: [] }).fresh;
    expect(plan({ ...input, configured, fresh: remade })).toEqual({
      refused: `${link} ${LINK_OUTSIDE}`,
    });
    const plain = join(realpathSync(outside.path), "plain.md");
    writeFileSync(plain, "");
    expect(
      plan({ ...input, configured: [{ from: plain, at: plain }], fresh: remade }),
    ).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: plain, at: plain, readOnly: true },
      ],
    });
  },
);

// A bind at the root of an entry the fence remakes would stand over the fresh entry whole, the host's /dev in place
// of bwrap's: refused by name in a plan and in the no-plan table alike; unshare leaves /dev the host's, so there
// is nothing to refuse and nothing to bind.
test("a configured path at the root of an entry the fence remakes is refused by name, in a plan and in the no-plan table alike", async () => {
  const dev: Rebind = { from: "/dev", at: "/dev" };
  const input = { at: "/home/example/project", workspace: BIND, root: ROOT, needed: [ROOT] };
  const remade = treesFor("bwrap", { writable: [], readOnly: [], configured: [] }).fresh;

  expect(plan({ ...input, configured: [dev], fresh: remade })).toEqual({
    refused: `/dev ${AT_FRESH_ROOT}`,
  });
  await expect(bareTable("bwrap", [dev])).rejects.toThrow(`/dev ${AT_FRESH_ROOT}`);
  expect(plan({ ...input, configured: [dev] })).toMatchObject({ rebind: [] });
  expect(await bareTable("unshare", [dev])).toEqual([]);
});

// bwrap holds a mount namespace with or without a plan, so its no-plan table covers /tmp and binds the run's own
// trees under it back at their paths, the bundle among them (the program runs from its own path with no plan), a
// configured path read-only at its spelling, ancestors first; a tree elsewhere is the host's as it stands. unshare
// opens no mount namespace without a plan, so its table is empty whatever stands under /tmp.
test("the no-plan table under bwrap binds the run's trees under /tmp back at their paths, the root written, a binary's directory, the bundle and a configured path read; under unshare it is empty", async () => {
  const mounts: FenceMounts = {
    writable: [ROOT, "/home/user/.cache/verbatim"],
    readOnly: ["/tmp/harness/bin", "/opt/harness"],
    configured: [{ from: "/tmp/example/compact.md", at: "/tmp/example/compact.md" }],
    bundle: { from: "/tmp/checkout/verbatim", at: `${ROOT}/package` },
  };

  await onPath(PLAIN_PATH, async () => {
    expect(remadeTable("bwrap", mounts)).toEqual([
      { from: ROOT, at: ROOT, readOnly: false },
      { from: "/tmp/harness/bin", at: "/tmp/harness/bin", readOnly: true },
      { from: "/tmp/checkout/verbatim", at: "/tmp/checkout/verbatim", readOnly: true },
      { from: "/tmp/example/compact.md", at: "/tmp/example/compact.md", readOnly: true },
    ]);
    expect(remadeTable("unshare", mounts)).toEqual([]);
  });
});

// The no-plan table judges links as the plan does: a link under bwrap's fresh /dev that nothing carries is the
// refusal, thrown as the mount table throws, and so is one under the covered /tmp; a link in a bound tree reaching
// a file under /dev is carried by that tree, so the file is bound at its real place, where the fresh /dev would
// hide it, the tree itself bound back under /tmp.
test.skipIf(!CLAIMABLE || OUTSIDE_ENTRY === undefined)(
  "the no-plan table: a link under the fresh /dev or the covered /tmp that nothing carries throws by name; a link in a bound tree reaching a file under /dev binds that file at its real place",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    using outside = mkdtempDisposableSync(join(OUTSIDE_ENTRY ?? sep, "verbatim-plan-test-"));
    const real = realpathSync(scratch.path);
    const remade = realpathSync(outside.path);
    const target = join(real, "compact.md");
    const devLink = join(remade, "link.md");
    const devFile = join(remade, "file.md");
    const hostLink = join(real, "into-dev.md");
    writeFileSync(target, "");
    writeFileSync(devFile, "");
    symlinkSync(target, devLink);
    symlinkSync(devFile, hostLink);

    await expect(bareTable("bwrap", [{ from: target, at: devLink }])).rejects.toThrow(
      `${devLink} ${LINK_OUTSIDE}`,
    );
    await expect(bareTable("bwrap", [{ from: devFile, at: hostLink }])).rejects.toThrow(
      `${hostLink} ${LINK_OUTSIDE}`,
    );
    const carried = await bareTable("bwrap", [{ from: devFile, at: hostLink }], [real]);
    expect(carried.filter((each) => within("/dev", each.at))).toEqual([
      { from: devFile, at: devFile, readOnly: true },
    ]);
    expect(carried.filter((each) => !within("/dev", each.at))).toEqual([
      { from: real, at: real, readOnly: false },
    ]);
  },
);

// A configured link reaching the root of an entry the fence remakes would land there once a tree carried it to its
// real place, a bind over the fresh entry whole: the refusal reads the destination after the move, in a plan and
// in the no-plan table alike; unshare leaves /dev the host's, so the link stays the host's too.
test.skipIf(!CLAIMABLE)(
  "a configured link reaching the root of an entry the fence remakes is refused by name after its move, in a plan and in the no-plan table alike",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const real = realpathSync(scratch.path);
    const link = join(real, "devices");
    symlinkSync("/dev", link);
    const configured: Rebind[] = [{ from: "/dev", at: link }];
    // The claim's entry is not the scratch's, and the scratch is a needed tree, so that tree carries the link
    // wherever the fence makes the scratch's entry fresh.
    const input = {
      at: OUTSIDE_CLAIM,
      workspace: LINKED_BIND,
      root: LINKED_ROOT,
      needed: [LINKED_ROOT, real],
    };
    const remade = treesFor("bwrap", { writable: [], readOnly: [], configured: [] }).fresh;

    expect(plan({ ...input, configured, fresh: remade })).toEqual({
      refused: `/dev ${AT_FRESH_ROOT}`,
    });
    await expect(bareTable("bwrap", configured, [real])).rejects.toThrow(`/dev ${AT_FRESH_ROOT}`);
    expect(plan({ ...input, configured })).toMatchObject({ rebind: [] });
    expect(await bareTable("unshare", configured, [real])).toEqual([]);
  },
);

// A configured link outside every entry the fence makes may reach its place through a second link under the fresh
// entry: the host's tree carries the first, the tmpfs would hold nothing at the second, so what the second reaches
// stands at its path, and the chain resolves inside as it does on this host; a link under a bound tree is that
// tree's and gets no bind of its own.
test.skipIf(!CLAIMABLE || OUTSIDE_ENTRY === undefined)(
  "a configured link whose chain crosses the fresh entry has each link there bound with what it reaches, so the chain resolves inside",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    using outside = mkdtempDisposableSync(join(OUTSIDE_ENTRY ?? sep, "verbatim-plan-test-"));
    const real = realpathSync(scratch.path);
    const archive = join(real, "archive", "prompt.md");
    const middle = join(real, "links", "current.md");
    const first = join(realpathSync(outside.path), "current.md");
    mkdirSync(dirname(archive), { recursive: true });
    mkdirSync(dirname(middle), { recursive: true });
    writeFileSync(archive, "");
    symlinkSync(archive, middle);
    symlinkSync(middle, first);
    const input = {
      at: LINKED_CLAIM,
      workspace: LINKED_BIND,
      root: LINKED_ROOT,
      needed: [LINKED_ROOT],
    };

    expect(plan({ ...input, configured: [{ from: archive, at: first }] })).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: archive, at: archive, readOnly: true },
        { from: archive, at: middle, readOnly: true },
      ],
    });
    // The middle link under a bound tree is shown by that tree as this host has it, so nothing stands in for it.
    expect(
      plan({
        ...input,
        readOnly: [join(real, "links")],
        configured: [{ from: archive, at: first }],
      }),
    ).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: join(real, "links"), at: join(real, "links"), readOnly: true },
        { from: archive, at: archive, readOnly: true },
      ],
    });
  },
);

// A container runtime mounts its own /dev, /proc and /sys over the image's, so a bind at one of them, spelled or
// carried there, is refused by the image binding's table as bwrap's own /dev is by the plan.
test("the image binding's mount table refuses a configured path at the runtime's own /dev, /proc or /sys by name", () => {
  for (const own of ["/dev", "/proc", "/sys"]) {
    expect(() =>
      mountTable({ writable: [], readOnly: [], configured: [{ from: own, at: own }] }),
    ).toThrow(`${own} ${AT_FRESH_ROOT}`);
  }
  expect(
    mountTable({
      writable: [],
      readOnly: [],
      configured: [{ from: "/dev/shm/x", at: "/dev/shm/x" }],
    }),
  ).toEqual([{ from: "/dev/shm/x", at: "/dev/shm/x", readOnly: true }]);
});

// A chain from outside the fresh entry through a link under it into the claim: the middle link stands in no bound
// tree and the tmpfs holds nothing there, and only the fence's whole mount table could say what stands at its
// target in the laid tree, so the plan refuses it by name, with the claim on this host or gone from it; the middle
// link under a bound tree is that tree's and the chain resolves inside.
test.skipIf(!CLAIMABLE || OUTSIDE_ENTRY === undefined)(
  "a chain crossing the fresh entry into the claim through a link nothing carries is refused by name; under a bound tree it resolves",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    using outside = mkdtempDisposableSync(join(OUTSIDE_ENTRY ?? sep, "verbatim-plan-test-"));
    const real = realpathSync(scratch.path);
    const claim = join(real, "project");
    const tree = join(real, "tree");
    const middle = join(real, "links", "current.md");
    const first = join(realpathSync(outside.path), "current.md");
    mkdirSync(join(claim, "docs"), { recursive: true });
    mkdirSync(join(tree, "docs"), { recursive: true });
    mkdirSync(dirname(middle), { recursive: true });
    writeFileSync(join(claim, "docs", "prompt.md"), "host");
    writeFileSync(join(tree, "docs", "prompt.md"), "laid");
    symlinkSync(join(claim, "docs", "prompt.md"), middle);
    symlinkSync(middle, first);
    const configured: Rebind[] = [{ from: join(tree, "docs", "prompt.md"), at: first }];
    const input = {
      at: claim,
      workspace: { kind: "bind", tree } as const,
      root: LINKED_ROOT,
      needed: [LINKED_ROOT],
      configured,
    };

    expect(plan(input)).toEqual({ refused: `${middle} ${CROSSES_CLAIM}` });
    expect(plan({ ...input, readOnly: [dirname(middle)] })).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: dirname(middle), at: dirname(middle), readOnly: true },
      ],
    });
    rmSync(claim, { recursive: true });
    expect(plan(input)).toEqual({ refused: `${middle} ${CROSSES_CLAIM}` });
  },
);

// The plan walks this host as the fence's kernel would and never enters the claim's own directory: a claim whose
// parent this user cannot open is planned all the same, where a walk into it would meet EACCES. Each link reaches
// the place under the claim where the laid tree stands, a tree not laid yet (the plan is made before it) included,
// and is left out there: the one outside the fresh entry carried by the host's tree, the one under the entry by
// the read-only tree holding it, which binds alone.
test.skipIf(!CLAIMABLE || OUTSIDE_ENTRY === undefined)(
  "a claim whose parent this user cannot open is planned without the walk entering it, its links into the claim left out",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    using outside = mkdtempDisposableSync(join(OUTSIDE_ENTRY ?? sep, "verbatim-plan-test-"));
    const real = realpathSync(scratch.path);
    const claim = join(real, "closed", "project");
    const carrier = join(real, "carrier");
    const link = join(realpathSync(outside.path), "into.md");
    const under = join(carrier, "into.md");
    mkdirSync(claim, { recursive: true });
    mkdirSync(carrier);
    symlinkSync(join(claim, "prompt.md"), link);
    symlinkSync(join(claim, "prompt.md"), under);
    chmodSync(join(real, "closed"), 0o000);
    try {
      expect(
        plan({
          at: claim,
          workspace: LINKED_BIND,
          root: LINKED_ROOT,
          needed: [LINKED_ROOT],
          readOnly: [carrier],
          configured: [
            { from: join(LINKED_TREE, "prompt.md"), at: link },
            { from: join(LINKED_TREE, "prompt.md"), at: under },
          ],
        }),
      ).toMatchObject({
        rebind: [
          { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
          { from: carrier, at: carrier, readOnly: true },
        ],
      });
    } finally {
      chmodSync(join(real, "closed"), 0o700);
    }
  },
);

// A host link at an ancestor of the claim (a session directory linked to its real place): inside the fence the
// fresh entry's directory stands there, so a configured link spelled through it reaches the laid tree at the claim,
// where it moves and is dropped, in either order of the list, while the host's place behind the link binds as
// itself; this host's own walk of the link ends behind the link. The link's directory unbound, the link is one
// nothing carries.
test.skipIf(!CLAIMABLE)(
  "a configured link through a host link at the claim's ancestor reaches the laid tree, not the host's place behind the link, in either order",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const real = realpathSync(scratch.path);
    const session = join(real, "session");
    const claim = join(session, "project");
    const tree = join(real, "tree");
    const home = join(real, "home");
    const behind = join(real, "actual", "project", "docs");
    const link = join(home, "link");
    mkdirSync(behind, { recursive: true });
    mkdirSync(join(tree, "docs"), { recursive: true });
    mkdirSync(home);
    symlinkSync(join(real, "actual"), session);
    symlinkSync(join(claim, "docs"), link);
    const configured: Rebind[] = [
      { from: home, at: home },
      { from: join(tree, "docs"), at: link },
      { from: behind, at: behind },
    ];
    const input = {
      at: claim,
      workspace: { kind: "bind", tree } as const,
      root: LINKED_ROOT,
      needed: [LINKED_ROOT],
    };
    const expected = {
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: home, at: home, readOnly: true },
        { from: behind, at: behind, readOnly: true },
      ],
    };

    expect(realpathSync.native(link)).toBe(behind);
    expect(plan({ ...input, configured })).toMatchObject(expected);
    expect(plan({ ...input, configured: configured.toReversed() })).toMatchObject(expected);
    expect(plan({ ...input, configured: configured.slice(1) })).toEqual({
      refused: `${link} ${LINK_OUTSIDE}`,
    });
  },
);

// A carried link whose text enters a host directory under the entry and leaves it again (a `..` after it): the
// kernel inside must enter that directory too, which the tmpfs lacks, so the plan binds it at its own path; a text
// that passes no such directory binds none. The directories above the spelling and above the place reached are the
// prelude's to make, never bound.
test.skipIf(!CLAIMABLE)(
  "a host directory a carried link's text enters and leaves is bound at its own path",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const real = realpathSync(scratch.path);
    const claim = join(real, "session", "work");
    const tree = join(real, "tree");
    const carrier = join(real, "carrier");
    const detour = join(real, "detour");
    mkdirSync(join(claim, "docs"), { recursive: true });
    mkdirSync(join(tree, "docs"), { recursive: true });
    mkdirSync(carrier);
    mkdirSync(detour);
    symlinkSync("../detour/../session/work/docs", join(carrier, "via"));
    symlinkSync("../session/work/docs", join(carrier, "direct"));
    const input = {
      at: claim,
      workspace: { kind: "bind", tree } as const,
      root: LINKED_ROOT,
      needed: [LINKED_ROOT],
      readOnly: [carrier],
    };
    const configured = (name: string): Rebind[] => [
      { from: join(tree, "docs"), at: join(carrier, name) },
    ];

    expect(plan({ ...input, configured: configured("via") })).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: carrier, at: carrier, readOnly: true },
        { from: detour, at: detour, readOnly: true },
      ],
    });
    expect(plan({ ...input, configured: configured("direct") })).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: carrier, at: carrier, readOnly: true },
      ],
    });
  },
);

// A link on a carried link's way that nothing carries is bound as a directory at its own path, so a `..` right
// after it is the parent of the link's path inside, where this host's link has the parent of its target: a way
// that leaves the target by `..` reaches nowhere inside and the link is refused by name; one that descends into the
// target resolves through the bind.
test.skipIf(!CLAIMABLE)(
  "a carried link's way that climbs out of an uncarried link's target by dot-dot is refused; one descending into it resolves",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const real = realpathSync(scratch.path);
    const claim = join(real, "session", "work");
    const tree = join(real, "tree");
    const carrier = join(real, "carrier");
    const target = join(real, "deep", "target");
    mkdirSync(claim, { recursive: true });
    mkdirSync(tree);
    mkdirSync(carrier);
    mkdirSync(join(target, "inner"), { recursive: true });
    writeFileSync(join(real, "deep", "marker"), "");
    symlinkSync(target, join(real, "mid"));
    symlinkSync("../mid/../marker", join(carrier, "climbing"));
    symlinkSync("../mid/inner", join(carrier, "descending"));
    const input = {
      at: claim,
      workspace: { kind: "bind", tree } as const,
      root: LINKED_ROOT,
      needed: [LINKED_ROOT],
      readOnly: [carrier],
    };
    const configured = (name: string, from: string): Rebind[] => [
      { from, at: join(carrier, name) },
    ];

    expect(realpathSync.native(join(carrier, "climbing"))).toBe(join(real, "deep", "marker"));
    expect(
      plan({ ...input, configured: configured("climbing", join(real, "deep", "marker")) }),
    ).toEqual({ refused: `${join(real, "mid")} ${LINK_OUTSIDE}` });
    // A `..` taken before the link is followed leaves no target of it: the way climbs out of `deep/target` on
    // this host's own names, then descends into the target again, which the fence resolves through the bind.
    symlinkSync("../deep/target/../target/inner", join(carrier, "climbing-before"));
    // A link beside its target: the `..` after it reaches the same parent inside and on this host, so the plan
    // binds the target at the link's path and refuses nothing.
    mkdirSync(join(real, "sibling"));
    symlinkSync("sibling", join(real, "beside-link"));
    writeFileSync(join(real, "marker"), "");
    symlinkSync("../beside-link/../marker", join(carrier, "beside"));
    expect(realpathSync.native(join(carrier, "beside"))).toBe(join(real, "marker"));
    expect(
      plan({ ...input, configured: configured("beside", join(real, "marker")) }),
    ).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: carrier, at: carrier, readOnly: true },
        { from: join(real, "marker"), at: join(real, "marker"), readOnly: true },
        { from: join(real, "sibling"), at: join(real, "beside-link"), readOnly: true },
        { from: join(real, "sibling"), at: join(real, "sibling"), readOnly: true },
      ],
    });
    expect(realpathSync.native(join(carrier, "climbing-before"))).toBe(join(target, "inner"));
    expect(
      plan({ ...input, configured: configured("climbing-before", join(target, "inner")) }),
    ).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: carrier, at: carrier, readOnly: true },
        { from: join(target, "inner"), at: join(target, "inner"), readOnly: true },
      ],
    });
    expect(
      plan({ ...input, configured: configured("descending", join(target, "inner")) }),
    ).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: carrier, at: carrier, readOnly: true },
        { from: target, at: join(real, "mid"), readOnly: true },
        { from: join(target, "inner"), at: join(target, "inner"), readOnly: true },
      ],
    });
  },
);

// The fence's own roots are never hops: a carried link's text that enters the remade /dev or the entry and leaves
// it by `..` passes through what the fence makes fresh, and no bind stands over the root for it.
test.skipIf(!CLAIMABLE)(
  "a carried link's way through a remade root or the entry binds nothing over the root",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const real = realpathSync(scratch.path);
    const claim = join(real, "session", "work");
    const tree = join(real, "tree");
    const carrier = join(real, "carrier");
    mkdirSync(join(claim, "docs"), { recursive: true });
    mkdirSync(join(tree, "docs"), { recursive: true });
    mkdirSync(carrier);
    symlinkSync(`/dev/..${real}/session/work/docs`, join(carrier, "via-dev"));
    symlinkSync(`${ENTRY}/..${real}/session/work/docs`, join(carrier, "via-entry"));
    const remade = treesFor("bwrap", { writable: [], readOnly: [], configured: [] }).fresh;
    const input = {
      at: claim,
      workspace: { kind: "bind", tree } as const,
      root: LINKED_ROOT,
      needed: [LINKED_ROOT],
      readOnly: [carrier],
      fresh: remade,
    };
    const expected = {
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: carrier, at: carrier, readOnly: true },
      ],
    };

    for (const name of ["via-dev", "via-entry"]) {
      expect(realpathSync.native(join(carrier, name))).toBe(join(claim, "docs"));
      expect(
        plan({ ...input, configured: [{ from: join(tree, "docs"), at: join(carrier, name) }] }),
      ).toMatchObject(expected);
    }
    // An image binding makes the whole root fresh: the runtime's own /dev is no hop there either, and a configured
    // path at it is the same refusal the mount table gives.
    const image = { ...input, fresh: "root" as const };
    expect(
      plan({ ...image, configured: [{ from: join(tree, "docs"), at: join(carrier, "via-dev") }] }),
    ).toMatchObject({ rebind: expected.rebind.map((mount) => ({ at: mount.at })) });
    expect(plan({ ...image, configured: [{ from: "/dev", at: "/dev" }] })).toEqual({
      refused: `/dev ${AT_FRESH_ROOT}`,
    });
  },
);

// A link on a carried link's way, under the entry and carried by nothing, that leads to a directory above the
// claim: the fence makes that directory fresh (an absent one, or a link on this host), or the host's stands there
// with its own copy of the workspace; a bind of either at the link's path would stand the wrong tree under it, so
// the plan refuses the link by name, as it refuses one leading into the claim.
test.skipIf(!CLAIMABLE)(
  "a link nothing carries leading to a directory above the claim is refused by name, fresh or the host's",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const real = realpathSync(scratch.path);
    const tree = join(real, "tree");
    const carrier = join(real, "carrier");
    mkdirSync(join(tree, "docs"), { recursive: true });
    mkdirSync(carrier);
    mkdirSync(join(real, "parent", "work", "docs"), { recursive: true });
    symlinkSync("../mid/work/docs", join(carrier, "chain"));
    const configured: Rebind[] = [{ from: join(tree, "docs"), at: join(carrier, "chain") }];
    const input = {
      workspace: { kind: "bind", tree } as const,
      root: LINKED_ROOT,
      needed: [LINKED_ROOT],
      readOnly: [carrier],
      configured,
    };
    const refused = { refused: `${join(real, "mid")} ${CROSSES_CLAIM}` };

    symlinkSync("session", join(real, "mid"));
    expect(plan({ ...input, at: join(real, "session", "work") })).toEqual(refused);
    rmSync(join(real, "mid"));
    symlinkSync("parent", join(real, "mid"));
    expect(plan({ ...input, at: join(real, "parent", "work") })).toEqual(refused);
  },
);

// A configured link to a directory the fence makes fresh above the claim (its parent, absent on this host): the
// launcher names the fresh directory's own spelling as the source, which the plan drops where a bound tree carries
// the link (the fence's directory stands there inside) and refuses where none does.
test.skipIf(!CLAIMABLE)(
  "a configured link to a fresh directory above the claim is dropped where carried and refused where not",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const real = realpathSync(scratch.path);
    const session = join(real, "session");
    const home = join(real, "home");
    const alias = join(home, "alias");
    mkdirSync(home);
    symlinkSync(session, alias);
    const input = {
      at: join(session, "work"),
      workspace: LINKED_BIND,
      root: LINKED_ROOT,
      needed: [LINKED_ROOT],
    };
    const toFresh: Rebind = { from: session, at: alias };

    expect(plan({ ...input, configured: [{ from: home, at: home }, toFresh] })).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: home, at: home, readOnly: true },
      ],
    });
    expect(plan({ ...input, configured: [toFresh] })).toEqual({
      refused: `${alias} ${LINK_OUTSIDE}`,
    });
  },
);

// A link the placement lays inside the workspace is the laid tree's, bound whole at the claim: a carried link's
// way through it, a `..` after it included, resolves inside as the kernel resolves it, so the plan binds nothing
// for the laid link and refuses nothing; a link on the way outside the claim that nothing carries still refuses
// (the climbing test above).
test.skipIf(!CLAIMABLE)(
  "a carried link's way through a link inside the laid tree, a dot-dot after it, binds nothing for the laid link",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const real = realpathSync(scratch.path);
    const claim = join(real, "claimed", "work");
    const tree = join(real, "tree");
    const home = join(real, "home");
    mkdirSync(claim, { recursive: true });
    mkdirSync(join(tree, "a"), { recursive: true });
    mkdirSync(join(tree, "b"));
    mkdirSync(home);
    writeFileSync(join(tree, "x"), "");
    symlinkSync("../b", join(tree, "a", "l"));
    symlinkSync(`${claim}/a/l/../x`, join(home, "via"));

    expect(
      plan({
        at: claim,
        workspace: { kind: "bind", tree } as const,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        configured: [
          { from: home, at: home },
          { from: join(tree, "x"), at: join(home, "via") },
        ],
      }),
    ).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: home, at: home, readOnly: true },
      ],
    });
  },
);

// The image's table for a run that claims `claim`, as its plan makes it over `mounts`: the plan's rebinds, its whole
// table, judged with the claim as a run with one is.
function imageTable(mounts: Omit<FenceMounts, "bundle">, claim: string): readonly PlanMount[] {
  const made = planFor({
    at: claim,
    workspace: LINKED_BIND,
    root: LINKED_ROOT,
    needed: mounts.writable,
    readOnly: mounts.readOnly,
    searched: [],
    configured: mounts.configured,
    fresh: "root",
  });
  if ("refused" in made) throw new Error(made.refused);

  return made.rebind;
}

// A plan over no read-only tree, no searched directory and no configured path, for a fence making the claim's
// entry fresh: the case most of these pin.
function plan(input: Partial<PlanInput> & Pick<PlanInput, "at" | "workspace" | "root" | "needed">) {
  return planFor({ readOnly: [], searched: [], configured: [], fresh: [], ...input });
}

test("a claim under an entry holding needed trees: the entry fresh, those trees rebound in order, the tree at the claim, a scratch under the root", () => {
  expect(
    plan({ at: "/home/example/project", workspace: BIND, root: ROOT, needed: NEEDED }),
  ).toEqual({
    workspace: BIND,
    entry: "/home",
    rebind: [
      { from: "/home/user/.cache/verbatim", at: "/home/user/.cache/verbatim", readOnly: false },
      { from: "/home/user/.bun/bin/bun", at: "/home/user/.bun/bin/bun", readOnly: false },
    ],
    scratch: `${ROOT}/stage`,
  });
});

test("a claim under the temp directory's entry rebinds the root itself, so the run's own files stay reachable", () => {
  const at = "/tmp/verbatim-sandbox-old/workspace";

  expect(plan({ at, workspace: BIND, root: ROOT, needed: NEEDED })).toMatchObject({
    entry: "/tmp",
    rebind: [{ from: ROOT, at: ROOT }],
  });
});

const REFUSED: readonly [name: string, at: string, reason: string][] = [
  ["the root itself", "/", "it is the root"],
  [
    "a path under a system entry",
    "/usr/local/project",
    "its top-level entry /usr is one the host's root provides",
  ],
  [
    "a path under a lib entry",
    "/lib64/project",
    "its top-level entry /lib64 is one the host's root provides",
  ],
  ["a claim covering a needed tree", "/opt", "it covers /opt/harness"],
  ["a claim inside a needed tree", `${ROOT}/home/project`, `it is inside ${ROOT}`],
  ["a relative path", "project", "it is not an absolute path"],
  [
    "a path with a dot-dot segment, which would walk out of the fresh entry",
    "/home/../tmp/project",
    "it is not a normalized path",
  ],
  ["a path with a trailing separator", "/home/example/project/", "it is not a normalized path"],
  ["a path holding a NUL byte", "/home/example/project\0x", "it holds a control character"],
  ["a path holding a line break", "/home/example/project\narchive", "it holds a control character"],
  ["a path holding a C1 control", "/home/example/project\u0085x", "it holds a control character"],
];

test.each(REFUSED)("%s is refused with the reason", (_name, at, reason) => {
  expect(plan({ at, workspace: BIND, root: ROOT, needed: NEEDED })).toEqual({ refused: reason });
});

// A needed tree another needed tree shows at its real place is bound with it: bound on its own after it, a file's
// mount point would be made over the file the first bind already exposed, which the running interpreter refuses
// to have truncated. The trees are real, since the plan reads this host to see one shown by another.
test.skipIf(!CLAIMABLE)(
  "a needed tree another needed tree shows, or one named twice, is rebound once, by the tree that holds it",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const tools = join(realpathSync(scratch.path), "tools");
    const node = join(tools, "bin", "node");
    mkdirSync(dirname(node), { recursive: true });
    writeFileSync(node, "");
    const needed = [
      LINKED_ROOT,
      tools,
      node,
      tools,
      join(OUTSIDE_HOME, "user", ".cache", "verbatim"),
    ];

    expect(
      plan({ at: LINKED_CLAIM, workspace: LINKED_BIND, root: LINKED_ROOT, needed }),
    ).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: tools, at: tools, readOnly: false },
      ],
    });
  },
);

test("text is spelled on one line: a control character shows as its escape", () => {
  expect(onOneLine("/home/example/project\narchive\u0085x")).toBe(
    "/home/example/project\\u000aarchive\\u0085x",
  );
  expect(onOneLine("/home/example/project")).toBe("/home/example/project");
});

// A needed tree spelled with a trailing separator must still be seen to hold a claim under it, or the prelude's
// mkdir of the claim would write into the host directory bound back there.
test("a needed tree spelled with a trailing separator still refuses a claim inside it, and is rebound once with its plain spelling", () => {
  expect(
    plan({
      at: "/home/user/bin/project",
      workspace: BIND,
      root: ROOT,
      needed: ["/home/user/bin/"],
    }),
  ).toEqual({ refused: "it is inside /home/user/bin" });
  expect(
    plan({
      at: "/home/example/project",
      workspace: BIND,
      root: ROOT,
      needed: ["/home/user/bin/", "/home/user/bin"],
    }),
  ).toMatchObject({ rebind: [{ from: "/home/user/bin", at: "/home/user/bin" }] });
});

// A link at the top of the host (a merged `/bin`) has the root for its holder; the root holds every claim and is
// never rebound, so it is no needed tree whatever named it.
test("the root named among the needed trees refuses no claim and is never rebound", () => {
  expect(
    plan({ at: "/home/example/project", workspace: BIND, root: ROOT, needed: ["/", ROOT] }),
  ).toEqual({ workspace: BIND, entry: "/home", rebind: [], scratch: `${ROOT}/stage` });
});

// A fence binding over the host's tree needs what PATH finds, since a harness launcher looks its interpreter up
// there (an npm shim's `env node`): each PATH directory from its real path at its own spelling (a link's absolute
// text would be walked from the fresh root inside the fence, so a linked entry is bound from its target at the
// link's path), each directory a link on the node's lookup passes through, and the node's real path; a PATH entry
// that is no directory on this host is nothing. A fence binding into its own image searches its own PATH and needs
// its mounts alone. The bundle is needed under neither: a backend binds it at its own path. The scratch is read by
// its real path, as the plan reads every directory.
test.skipIf(!CLAIMABLE)(
  "the trees by fence: a host-binding fence searches PATH's directories from their real places and the node's lookup chain, an image-binding fence needs its mounts alone, and neither needs the bundle",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const root = realpathSync(scratch.path);
    const bin = join(root, "bin");
    const runtime = join(root, "runtime");
    const real = join(runtime, "versions", "v24", "bin", "node");
    const linked = join(root, "tools", "bin");
    const link = join(root, "link-to-bin");
    mkdirSync(bin);
    mkdirSync(dirname(real), { recursive: true });
    mkdirSync(linked, { recursive: true });
    writeFileSync(real, "");
    chmodSync(real, 0o755);
    symlinkSync(join("versions", "v24"), join(runtime, "current"));
    symlinkSync(join("..", "runtime", "current", "bin", "node"), join(bin, "node"));
    symlinkSync(linked, link);
    writeFileSync(join(root, "file"), "");

    const path = [bin, link, join(root, "file", "bin")].join(delimiter);
    await withVariable("PATH", path, async () => {
      const bundle = { from: "/home/user/verbatim", at: `${LINKED_ROOT}/package` };
      const configured = [{ from: "/srv/data/other", at: "/home/example/other" }];
      const mounts = { writable: [LINKED_ROOT], readOnly: ["/opt/harness"], configured, bundle };

      expect(treesFor("unshare", mounts)).toEqual({
        needed: [LINKED_ROOT],
        readOnly: ["/opt/harness", realpathSync(process.execPath)],
        // Each path once; the node's real path lies under the runtime directory a link passes through, and the plan
        // binds it with that directory.
        searched: [
          { from: bin, at: bin },
          { from: linked, at: link },
          { from: runtime, at: runtime },
          { from: real, at: real },
        ],
        configured,
        // With a claim shown, unshare holds a mount namespace and covers /tmp.
        fresh: ["/tmp"],
      });
      // The image's own root shows nothing of the host, so the container binds its mounts itself, the configured
      // paths among them, and makes the whole root fresh; the plan judges the configured paths and places the tree.
      expect(treesFor("container", mounts)).toEqual({
        needed: [LINKED_ROOT],
        readOnly: ["/opt/harness"],
        searched: [],
        configured,
        fresh: "root",
      });
    });
  },
);

// `npm run` puts the project's own `node_modules/.bin` on PATH: a searched path the claim holds is left out, the
// laid tree standing at the claim, and one that holds the claim too; a needed tree there is still refused. A PATH
// entry that is a link keeps its own path, bound from its target, so a lookup through it still resolves; a lookup
// reads, so the bind is read-only.
test("a searched path inside the claim, or holding it, is left out rather than refusing the claim; a needed tree there still refuses; a linked entry stays at its own path", () => {
  const at = "/home/example/project";
  const searched: Rebind[] = [
    { from: `${at}/node_modules/.bin`, at: `${at}/node_modules/.bin` },
    { from: "/home/example", at: "/home/example" },
    { from: "/opt/node/bin", at: "/home/example/bin" },
    { from: "/home/user/.local/bin", at: "/home/user/.local/bin" },
  ];

  expect(plan({ at, workspace: BIND, root: ROOT, needed: [ROOT], searched })).toEqual({
    workspace: BIND,
    entry: "/home",
    rebind: [
      { from: "/opt/node/bin", at: "/home/example/bin", readOnly: true },
      { from: "/home/user/.local/bin", at: "/home/user/.local/bin", readOnly: true },
    ],
    scratch: `${ROOT}/stage`,
  });
  expect(plan({ at, workspace: BIND, root: ROOT, needed: [`${at}/node_modules/.bin`] })).toEqual({
    refused: `it covers ${at}/node_modules/.bin`,
  });
});

// A settings file names a directory outside the workspace, which the derive reads on this host and the harness
// lists in its environment block; under the fresh entry it would vanish for the live run. The fence shows it from
// its real place at its configured spelling, read-only, so the harness lists what the derive lists and writes
// nothing into a caller's directory. One outside the entry the host's tree shows as it is; one the claim holds, or
// that holds the claim, is left out, since the laid tree stands at the claim (fenced checks at 2.1.353 of a session
// naming a directory outside the workspace read a remainder at the environment block before this rule).
test("a configured path under the entry is a read-only mount from its real place at its spelling; one outside the entry, one the claim holds, and one holding the claim are left out", () => {
  const at = "/home/example/project";
  const configured: Rebind[] = [
    { from: "/srv/data/other", at: "/home/example/other" },
    { from: `${at}/sub`, at: `${at}/sub` },
    { from: "/home/example", at: "/home/example" },
    { from: "/opt/shared", at: "/opt/shared" },
  ];

  expect(plan({ at, workspace: BIND, root: ROOT, needed: [ROOT], configured })).toEqual({
    workspace: BIND,
    entry: "/home",
    rebind: [{ from: "/srv/data/other", at: "/home/example/other", readOnly: true }],
    scratch: `${ROOT}/stage`,
  });
});

// A mount made over a path covers every earlier mount under it, so the plan binds ancestors first whatever list
// named them. A tree of the other mode under another keeps its own mount, after the tree holding it: a writable
// cache under a read-only configured home, a read-only configured path under the writable cache, which the run
// may not write through; a path named twice is one mount.
test("a tree under one of the other mode keeps its mount after it; a path named twice binds once; ancestors come first whatever named them", () => {
  const needed = [ROOT, "/home/user/.cache/verbatim"];
  const configured: Rebind[] = [
    { from: "/home/user/.cache/verbatim/prompts", at: "/home/user/.cache/verbatim/prompts" },
    { from: "/srv/user", at: "/home/user" },
    { from: "/srv/user", at: "/home/user" },
  ];

  expect(
    plan({ at: "/home/example/project", workspace: BIND, root: ROOT, needed, configured }),
  ).toEqual({
    workspace: BIND,
    entry: "/home",
    rebind: [
      { from: "/srv/user", at: "/home/user", readOnly: true },
      { from: "/home/user/.cache/verbatim", at: "/home/user/.cache/verbatim", readOnly: false },
      {
        from: "/home/user/.cache/verbatim/prompts",
        at: "/home/user/.cache/verbatim/prompts",
        readOnly: true,
      },
    ],
    scratch: `${ROOT}/stage`,
  });
});

// A directory on PATH and in the settings at once is one path, bound once; a PATH directory or a configured path
// a configured tree already shows at its real place needs no mount of its own, so the configured tree stays
// read-only throughout. The shown trees are real, since the plan reads this host to see one shown by another.
test.skipIf(!CLAIMABLE)(
  "a searched and a configured path that are one bind once; a searched or a configured path a configured tree shows at its real place is left out",
  () => {
    const bin: Rebind = {
      from: join(OUTSIDE_HOME, "user", "bin"),
      at: join(OUTSIDE_HOME, "user", "bin"),
    };
    expect(
      plan({
        at: OUTSIDE_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        searched: [bin],
        configured: [bin],
      }),
    ).toMatchObject({ rebind: [{ ...bin, readOnly: true }] });

    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const docs = join(realpathSync(scratch.path), "docs");
    mkdirSync(join(docs, "bin"), { recursive: true });
    mkdirSync(join(docs, "notes"));
    const searched: Rebind[] = [{ from: join(docs, "bin"), at: join(docs, "bin") }];
    const configured: Rebind[] = [
      { from: docs, at: docs },
      { from: join(docs, "notes"), at: join(docs, "notes") },
    ];
    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        searched,
        configured,
      }),
    ).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: docs, at: docs, readOnly: true },
      ],
    });
  },
);

// A bound tree may show a link where a configured path's spelling falls: a link is no mount destination (bwrap
// refuses one, a dangling one trips the prelude's mkdir), and a tree bound at a link's spelling would resolve the
// `..` links inside it against the spelling, so the configured source stands at its real place instead, which the
// spelling reaches through the tree's link, whatever the link's text. The host's links are read, so the scratch is real.
test.skipIf(!CLAIMABLE)(
  "a configured path a bound tree shows as a link stands at its real place, which the spelling reaches through the tree's link",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const { docs, archive } = linkedScratch(scratch.path);
    const shared = join(realpathSync(scratch.path), "shared");
    mkdirSync(shared);
    symlinkSync(shared, join(docs, "shared"));
    const configured: Rebind[] = [
      { from: docs, at: docs },
      { from: archive, at: join(docs, "current") },
      { from: shared, at: join(docs, "shared") },
    ];

    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        configured,
      }),
    ).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: docs, at: docs, readOnly: true },
        { from: archive, at: archive, readOnly: true },
        { from: shared, at: shared, readOnly: true },
      ],
    });
    expect(imageTable({ writable: [], readOnly: [], configured }, LINKED_CLAIM)).toEqual([
      { from: docs, at: docs, readOnly: true },
      { from: archive, at: archive, readOnly: true },
      { from: shared, at: shared, readOnly: true },
    ]);
  },
);

// A source stood at its real place is a tree too, which may carry another configured spelling as a link (the
// archive's `latest` reaching a release), so the moves repeat until none is left: the release stands at its own
// place however `latest` was spelled, and whether or not the archive's own bind is named.
const LINKED_SPELLINGS: readonly [
  name: string,
  latest: (docs: string, archive: string) => string,
  archiveNamed: boolean,
][] = [
  ["the archive's own path", (_docs, archive) => join(archive, "latest"), false],
  ["the link's path", (docs) => join(docs, "current", "latest"), false],
  [
    "the link's path beside the archive's own bind",
    (docs) => join(docs, "current", "latest"),
    true,
  ],
];

test.skipIf(!CLAIMABLE).each(LINKED_SPELLINGS)(
  "a configured path through a chain of links stands at the chain's end, spelled by %s",
  (_name, latest, archiveNamed) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const { docs, archive, release } = linkedScratch(scratch.path);
    const configured: Rebind[] = [
      { from: docs, at: docs },
      { from: archive, at: join(docs, "current") },
      ...(archiveNamed ? [{ from: archive, at: archive }] : []),
      { from: release, at: latest(docs, archive) },
    ];

    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        configured,
      }),
    ).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: docs, at: docs, readOnly: true },
        { from: archive, at: archive, readOnly: true },
        { from: release, at: release, readOnly: true },
      ],
    });
  },
);

// A configured spelling reaching its place through a link inside a bound tree stands at its real place, and where
// that place is the tree's own (`docs/link/leaf`, link -> a/b, leaf -> ../c, is the tree's `a/c`) the tree shows
// it already, so it binds nothing. One whose link leads out of the tree (`shared/link/realdir`, link -> ../sub)
// stands at its real place too, which the tree's link reaches inside the fence through the directories made for it.
test.skipIf(!CLAIMABLE)(
  "a configured spelling through a link inside a bound tree stands at its real place: bound by nothing where the tree shows it, bound there where the link leads out of the tree",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const root = realpathSync(scratch.path);
    const docs = join(root, "docs");
    mkdirSync(join(docs, "a", "b"), { recursive: true });
    mkdirSync(join(docs, "a", "c"));
    symlinkSync(join("a", "b"), join(docs, "link"));
    symlinkSync(join("..", "c"), join(docs, "a", "b", "leaf"));
    const throughLinks: Rebind[] = [
      { from: docs, at: docs },
      { from: join(docs, "a", "c"), at: join(docs, "link", "leaf") },
    ];
    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        configured: throughLinks,
      }),
    ).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: docs, at: docs, readOnly: true },
      ],
    });

    const shared = join(root, "shared");
    const realdir = join(root, "sub", "realdir");
    mkdirSync(shared);
    mkdirSync(realdir, { recursive: true });
    symlinkSync(join("..", "sub"), join(shared, "link"));
    const outOfTree: Rebind[] = [
      { from: shared, at: shared },
      { from: realdir, at: join(shared, "link", "realdir") },
    ];
    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        configured: outOfTree,
      }),
    ).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: shared, at: shared, readOnly: true },
        { from: realdir, at: realdir, readOnly: true },
      ],
    });
  },
);

// A mount is judged by the nearest tree holding it, never by one further up: a read-only configured path inside
// the writable cache inside a read-only configured home keeps its mount (the cache would show it writable), and a
// writable tree inside a read-only one inside a writable one keeps its own too. Real paths, since the plan reads
// this host to see one tree show another's place.
test.skipIf(!CLAIMABLE)(
  "a mount is shown only by the nearest tree holding it: a mode sandwich keeps the inner mount, both ways",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const root = realpathSync(scratch.path);
    const home = join(root, "home");
    const cache = join(home, ".cache", "verbatim");
    const prompts = join(cache, "prompts");
    mkdirSync(prompts, { recursive: true });
    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT, cache],
        configured: [
          { from: home, at: home },
          { from: prompts, at: prompts },
        ],
      }),
    ).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: home, at: home, readOnly: true },
        { from: cache, at: cache, readOnly: false },
        { from: prompts, at: prompts, readOnly: true },
      ],
    });

    const top = join(root, "top");
    const docs = join(top, "docs");
    const inner = join(docs, "cache");
    mkdirSync(inner, { recursive: true });
    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT, top, inner],
        configured: [{ from: docs, at: docs }],
      }),
    ).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: top, at: top, readOnly: false },
        { from: docs, at: docs, readOnly: true },
        { from: inner, at: inner, readOnly: false },
      ],
    });
  },
);

// A mount moved to its real place stands nowhere when that place is the root, or when the claim holds it or it
// holds the claim, so it carries no other spelling: a link into the claim's parent and a link to the root each
// leave the spelling under them a link no bound tree carries, refused by name.
test.skipIf(!CLAIMABLE)(
  "a moved mount at the root, or in the claim's way, carries nothing, so a link under it is refused by name",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const root = realpathSync(scratch.path);
    const docs = join(root, "docs");
    const example = join(root, "example");
    const realnotes = join(root, "realnotes");
    mkdirSync(docs);
    mkdirSync(join(example, "project"), { recursive: true });
    mkdirSync(realnotes);
    symlinkSync(join("..", "example"), join(docs, "ex"));
    symlinkSync(join("..", "realnotes"), join(example, "notes"));
    const overTheClaim: Rebind[] = [
      { from: docs, at: docs },
      { from: example, at: join(docs, "ex") },
      { from: realnotes, at: join(example, "notes") },
    ];
    expect(
      plan({
        at: join(example, "project"),
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        configured: overTheClaim,
      }),
    ).toEqual({ refused: `${join(example, "notes")} ${LINK_OUTSIDE}` });

    const target = join(root, "target");
    const standalone = join(root, "standalone");
    mkdirSync(target);
    symlinkSync(sep, join(docs, "rootlink"));
    symlinkSync(target, standalone);
    const overTheRoot: Rebind[] = [
      { from: docs, at: docs },
      { from: sep, at: join(docs, "rootlink") },
      { from: target, at: standalone },
    ];
    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        configured: overTheRoot,
      }),
    ).toEqual({ refused: `${standalone} ${LINK_OUTSIDE}` });
  },
);

// A configured spelling through a link no bound tree carries is refused whether or not PATH names the same
// spelling: the refusal reads the path, not which list named it first.
test.skipIf(!CLAIMABLE)(
  "a configured link no bound tree carries is refused even where PATH names the same link",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const root = realpathSync(scratch.path);
    const tools = join(root, "tools");
    const bin = join(root, "user", "bin");
    mkdirSync(tools);
    mkdirSync(dirname(bin), { recursive: true });
    symlinkSync(join("..", "tools"), bin);
    const link: Rebind = { from: tools, at: bin };

    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        searched: [link],
        configured: [link],
      }),
    ).toEqual({ refused: `${bin} ${LINK_OUTSIDE}` });
  },
);

// A spelling through a link on the way, not at its end, is the same case: inside a writable bound tree the link is
// the host's, so the mount stands at its real place, which the link reaches through the directories made for it;
// under no bound tree it is refused by name, never a mount point the prelude's mkdir trips on.
test.skipIf(!CLAIMABLE)(
  "a configured spelling through a link on the way stands at its real place under a bound tree, and is refused under none",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const root = realpathSync(scratch.path);
    const cache = join(root, "cache");
    const prompts = join(root, "sub", "prompts");
    const other = join(root, "other");
    mkdirSync(cache);
    mkdirSync(prompts, { recursive: true });
    mkdirSync(other);
    symlinkSync(join("..", "sub"), join(cache, "link"));
    symlinkSync(join("..", "sub"), join(other, "link"));

    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT, cache],
        configured: [{ from: prompts, at: join(cache, "link", "prompts") }],
      }),
    ).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: cache, at: cache, readOnly: false },
        { from: prompts, at: prompts, readOnly: true },
      ],
    });
    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        configured: [{ from: prompts, at: join(other, "link", "prompts") }],
      }),
    ).toEqual({ refused: `${join(other, "link", "prompts")} ${LINK_OUTSIDE}` });
  },
);

// A configured spelling that is itself a link, carried by no bound tree, has no place the spelling would reach: a
// tree bound at the spelling would resolve the `..` links inside it against the spelling, not its real place, so
// the plan refuses by name where the fence makes that path (under the entry; everywhere in an image), and leaves a
// link outside the entry to the host's tree, which shows it as it is.
test.skipIf(!CLAIMABLE)(
  "a configured spelling that is a link no bound tree carries is refused by name where the fence makes it, and left to the host's tree outside the entry",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const root = realpathSync(scratch.path);
    const target = join(root, "target");
    const link = join(root, "docs-link");
    mkdirSync(target);
    symlinkSync(target, link);
    const configured: Rebind[] = [{ from: target, at: link }];
    const refused = `${link} ${LINK_OUTSIDE}`;

    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        configured,
      }),
    ).toEqual({
      refused,
    });
    expect(() => imageTable({ writable: [], readOnly: [], configured }, LINKED_CLAIM)).toThrow(
      refused,
    );
    expect(
      plan({
        at: OUTSIDE_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        configured,
      }),
    ).toMatchObject({ rebind: [] });
  },
);

// No link's text is read: a link whose text climbs through another link (`docs/link -> ../other/sub/../target`
// with `other/sub -> ../deep/inner`) and a symlinked configured directory whose inner link climbs out (`a/docs ->
// b/docs`, `b/docs/link -> ../sibling`) are each a configured spelling no bound tree carries, refused by name
// rather than placed by a reading of the text. A PATH entry that is a link under a configured tree stands at its
// real place, which the tree's link reaches; one under no bound tree keeps its own path, from its target, as a
// lookup through it needs and as every PATH link always has.
test.skipIf(!CLAIMABLE)(
  "a configured link no bound tree carries is refused whatever its text; a searched link under a bound tree stands at its real place, and under none at its own path",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const root = realpathSync(scratch.path);
    const docs = join(root, "c", "docs");
    const other = join(root, "c", "other");
    const deep = join(root, "c", "deep");
    mkdirSync(docs, { recursive: true });
    mkdirSync(join(other, "target"), { recursive: true });
    mkdirSync(join(deep, "inner"), { recursive: true });
    mkdirSync(join(deep, "target"));
    symlinkSync("../other/sub/../target", join(docs, "link"));
    symlinkSync(join("..", "deep", "inner"), join(other, "sub"));
    const climbing: Rebind[] = [
      { from: join(deep, "target"), at: join(docs, "link") },
      { from: join(other, "target"), at: join(other, "target") },
    ];
    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        configured: climbing,
      }),
    ).toEqual({ refused: `${join(docs, "link")} ${LINK_OUTSIDE}` });

    const a = join(root, "s", "a");
    const b = join(root, "s", "b");
    mkdirSync(join(a, "sibling"), { recursive: true });
    mkdirSync(join(b, "docs"), { recursive: true });
    mkdirSync(join(b, "sibling"));
    symlinkSync(join("..", "b", "docs"), join(a, "docs"));
    symlinkSync(join("..", "sibling"), join(b, "docs", "link"));
    const symlinkedTree: Rebind[] = [
      { from: join(b, "docs"), at: join(a, "docs") },
      { from: join(b, "sibling"), at: join(a, "docs", "link") },
      { from: join(a, "sibling"), at: join(a, "sibling") },
    ];
    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        configured: symlinkedTree,
      }),
    ).toEqual({ refused: `${join(a, "docs")} ${LINK_OUTSIDE}` });

    const user = join(root, "h", "user");
    const tools = join(root, "h", "tools", "bin");
    mkdirSync(user, { recursive: true });
    mkdirSync(tools, { recursive: true });
    symlinkSync(join("..", "tools", "bin"), join(user, "bin"));
    const searched: Rebind[] = [{ from: tools, at: join(user, "bin") }];
    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        searched,
        configured: [{ from: user, at: user }],
      }),
    ).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: user, at: user, readOnly: true },
        { from: tools, at: tools, readOnly: true },
      ],
    });
    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        searched,
      }),
    ).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: tools, at: join(user, "bin"), readOnly: true },
      ],
    });
  },
);

// The run writes through its writable trees, so a configured path that names one of them, or whose link lands on
// one, never turns it read-only: the writable mount stands and the configured entry binds nothing.
test.skipIf(!CLAIMABLE)(
  "the writable mount wins where a configured path names it or a link lands on it",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const { docs, archive } = linkedScratch(scratch.path);
    const cache = join(OUTSIDE_HOME, "user", ".cache", "verbatim");

    expect(
      imageTable(
        {
          writable: [archive],
          readOnly: [],
          configured: [
            { from: docs, at: docs },
            { from: archive, at: join(docs, "current") },
          ],
        },
        LINKED_CLAIM,
      ),
    ).toEqual([
      { from: archive, at: archive, readOnly: false },
      { from: docs, at: docs, readOnly: true },
    ]);
    expect(
      plan({
        at: OUTSIDE_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT, cache],
        configured: [{ from: cache, at: cache }],
      }),
    ).toMatchObject({ rebind: [{ from: cache, at: cache, readOnly: false }] });
  },
);

// A tree the run reads is bound read-only under the fresh entry as the container has always had it, and a claim
// over or under one is refused as over or under a written tree.
test("a read-only tree under the entry is bound read-only, and a claim over or under one is refused", () => {
  const pkg = "/home/user/pkg";

  expect(
    plan({
      at: "/home/example/project",
      workspace: BIND,
      root: ROOT,
      needed: [ROOT],
      readOnly: [pkg],
    }),
  ).toMatchObject({
    rebind: [{ from: pkg, at: pkg, readOnly: true }],
  });
  expect(
    plan({ at: "/home/user", workspace: BIND, root: ROOT, needed: [ROOT], readOnly: [pkg] }),
  ).toEqual({
    refused: `it covers ${pkg}`,
  });
  expect(
    plan({ at: `${pkg}/sub`, workspace: BIND, root: ROOT, needed: [ROOT], readOnly: [pkg] }),
  ).toEqual({
    refused: `it is inside ${pkg}`,
  });
});

// Every mount's source is its real place, whatever list named it: an npm launcher's optional package sits at the
// link pnpm lays under node_modules (mountsFor names that spelling, where node resolves it), so under a bound
// node_modules it stands at its real place like any configured spelling through a link, and a configured path at
// the same spelling is no link outside every tree.
test.skipIf(!CLAIMABLE)(
  "a read-only tree spelled through a link stands at its real place under a bound tree, and names no refusal when configured beside it",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const root = realpathSync(scratch.path);
    const modules = join(root, "lib", "node_modules");
    const store = join(root, "store", "launcher-plat");
    const linked = join(modules, "@example", "launcher-plat");
    mkdirSync(join(modules, "@example"), { recursive: true });
    mkdirSync(store, { recursive: true });
    symlinkSync(join("..", "..", "..", "store", "launcher-plat"), linked);
    const expected = {
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: modules, at: modules, readOnly: true },
        { from: store, at: store, readOnly: true },
      ],
    };

    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        readOnly: [modules, linked],
        configured: [{ from: modules, at: modules }],
      }),
    ).toMatchObject(expected);
    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        readOnly: [modules, linked],
        configured: [
          { from: modules, at: modules },
          { from: store, at: linked },
        ],
      }),
    ).toMatchObject(expected);
  },
);

// A mount bound at a spelling through a link (a PATH link under no bound tree, kept at its own path) is a directory
// inside the fence, not the host's link, so it carries no other spelling: a configured relative link under it would
// resolve against the spelling and misroute, and is refused by name instead.
test.skipIf(!CLAIMABLE)(
  "a mount kept at a spelling through a link carries nothing, so a configured link under it is refused by name",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const root = realpathSync(scratch.path);
    const a = join(root, "s", "a");
    const b = join(root, "s", "b");
    mkdirSync(join(a, "sibling"), { recursive: true });
    mkdirSync(join(b, "docs"), { recursive: true });
    mkdirSync(join(b, "sibling"));
    symlinkSync(join("..", "b", "docs"), join(a, "docs"));
    symlinkSync(join("..", "sibling"), join(b, "docs", "link"));

    expect(
      plan({
        at: LINKED_CLAIM,
        workspace: LINKED_BIND,
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        searched: [{ from: join(b, "docs"), at: join(a, "docs") }],
        configured: [
          { from: join(b, "sibling"), at: join(a, "docs", "link") },
          { from: join(a, "sibling"), at: join(a, "sibling") },
        ],
      }),
    ).toEqual({ refused: `${join(a, "docs", "link")} ${LINK_OUTSIDE}` });
  },
);

// The image's root shows nothing of the host, so the container binds every mount itself, through the same table:
// a configured path equal to the claim, or under it, is the laid tree's; one equal to a mount at its own place is
// one mount; one under the writable cache keeps its read-only mount inside it; the rest in mount order, ancestors
// first, the given order among siblings; with no claim a configured path is bound, and one under it that this
// host shows nowhere (the paths here are made up) is bound too.
test("the image binding's mount table: the trees at their place, the configured paths read-only, the claim's own left out, one mount per path, ancestors first", () => {
  const at = "/home/example/project";
  const mounts = {
    writable: [ROOT, "/home/user/.cache/verbatim"],
    readOnly: ["/opt/verbatim"],
    configured: [
      { from: at, at },
      { from: `${at}/sub`, at: `${at}/sub` },
      { from: "/opt/verbatim", at: "/opt/verbatim" },
      { from: "/srv/docs", at: "/home/user/docs/" },
      { from: "/home/user/.cache/verbatim/prompts", at: "/home/user/.cache/verbatim/prompts" },
    ],
  };

  expect(imageTable(mounts, at)).toEqual([
    { from: ROOT, at: ROOT, readOnly: false },
    { from: "/opt/verbatim", at: "/opt/verbatim", readOnly: true },
    { from: "/srv/docs", at: "/home/user/docs", readOnly: true },
    { from: "/home/user/.cache/verbatim", at: "/home/user/.cache/verbatim", readOnly: false },
    {
      from: "/home/user/.cache/verbatim/prompts",
      at: "/home/user/.cache/verbatim/prompts",
      readOnly: true,
    },
  ]);
  expect(mountTable(mounts).map((mount) => mount.at)).toEqual([
    ROOT,
    "/opt/verbatim",
    at,
    "/home/user/docs",
    "/home/user/.cache/verbatim",
    `${at}/sub`,
    "/home/user/.cache/verbatim/prompts",
  ]);
});

// A caller's directory is the lower of the overlay at the claim, and the host fences bind the host's tree through,
// so the directory stands at its own path inside the fence too, writable, unless the plan binds it read-only
// there: outside the claim's entry, which the host's tree carries, and under the entry, where it is bound back as
// any tree there is, beneath a rebound PATH entry above it or alone; a lower the claim holds, or that holds the
// claim, is the workspace's own place and gets no bind of its own. The upper is the run's, under the root.
test("an overlay plan binds the lower read-only over its own path, outside the entry and under it, in depth order with the rebinds, and leaves a lower at the claim's own place to the overlay", () => {
  const layered = (at: string, lower: string) =>
    plan({ at, workspace: { kind: "overlay", lower }, root: ROOT, needed: [ROOT] });
  const checkout = "/srv/checkouts/project";

  expect(layered("/home/example/project", checkout)).toEqual({
    workspace: { kind: "overlay", lower: checkout, upper: `${ROOT}/overlay` },
    entry: "/home",
    rebind: [{ from: checkout, at: checkout, readOnly: true }],
    scratch: `${ROOT}/stage`,
  });
  const app = "/home/user/projects/app";
  expect(layered("/home/example/project", app)).toMatchObject({
    rebind: [{ from: app, at: app, readOnly: true }],
  });
  expect(layered("/home/example/project", `${app}/`)).toMatchObject({
    workspace: { kind: "overlay", lower: app },
    rebind: [{ from: app, at: app, readOnly: true }],
  });
  expect(layered("/srv/repo/sub", "/srv/repo")).toMatchObject({ entry: "/srv", rebind: [] });
  expect(layered("/srv/repo", "/srv/repo/sub")).toMatchObject({ rebind: [] });
  expect(layered("/srv/repo", "/srv/repo")).toMatchObject({ rebind: [] });
});

// A lower that holds the claim is the workspace's own place, bound nowhere else, so it carries no link: a configured
// link under it outside the claim is refused as under a bound tree, never rewritten to its target, which the fenced
// harness would find missing at the link's place.
test.skipIf(!CLAIMABLE)(
  "a lower holding the claim carries no configured link under it: the link is refused as outside every tree, as under a bound tree",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const real = realpathSync(scratch.path);
    const repo = join(real, "repo");
    const claim = join(repo, "sub");
    const target = join(real, "target", "prompt.md");
    const link = join(repo, "link");
    mkdirSync(claim, { recursive: true });
    mkdirSync(dirname(target));
    writeFileSync(target, "");
    symlinkSync(join("..", "target", "prompt.md"), link);
    const configured = [{ from: target, at: link }];

    for (const workspace of [LINKED_BIND, { kind: "overlay", lower: repo }] as const) {
      expect(
        plan({ at: claim, workspace, root: LINKED_ROOT, needed: [LINKED_ROOT], configured }),
      ).toEqual({ refused: `${link} ${LINK_OUTSIDE}` });
    }
  },
);

// The fence mounts the directory a lower's spelling reaches, so a lower given through a link is judged and bound
// by its real place: a tree the run writes under the real directory refuses it, and its read-only bind stands at
// the real path, never at the link's, which the mount would follow to the same directory anyway.
test.skipIf(!CLAIMABLE)(
  "a lower given through a link is refused and bound by the directory the link reaches",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const real = realpathSync(scratch.path);
    const checkout = join(real, "checkout");
    const link = join(real, "link");
    mkdirSync(checkout);
    symlinkSync("checkout", link);
    const layered = (needed: readonly string[]) =>
      plan({
        at: "/home/example/project",
        workspace: { kind: "overlay", lower: link },
        root: ROOT,
        needed,
      });

    expect(layered([ROOT, join(checkout, ".cache")])).toEqual({
      refused: `the workspace ${checkout} holds ${join(checkout, ".cache")}, which the run writes`,
    });
    expect(layered([ROOT])).toMatchObject({
      workspace: { kind: "overlay", lower: checkout },
      rebind: [{ from: checkout, at: checkout, readOnly: true }],
    });
  },
);

// The lower is read on this host, never through the claim's view, which shows the lower itself at the claim: a
// workspace two directories below the recorded cwd's path would read through that view as its parent (the claim
// showing the project, `clones` missing inside it), and the fence would mount the parent, without the project's
// own files.
test.skipIf(!CLAIMABLE)(
  "a lower below the claim's own path is the directory named, never its parent read through the claim's view",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
    const claim = join(realpathSync(scratch.path), "recorded");
    const lower = join(claim, "clones", "project");
    mkdirSync(lower, { recursive: true });
    const made = plan({
      at: claim,
      workspace: { kind: "overlay", lower },
      root: ROOT,
      needed: [ROOT],
    });

    expect(made).toMatchObject({ workspace: { kind: "overlay", lower } });
    expect("rebind" in made ? made.rebind.map((mount) => mount.from) : []).not.toContain(
      join(claim, "clones"),
    );
  },
);

// The run writes the lower through no path, so a tree it writes at or inside the lower (a cache root under the
// checkout) has no plan, named; a read-only tree inside it (the program's own package installed there) and a
// configured file inside it (a prompt file the harness requires) stay, read through the lower's own bind; the root
// as a workspace would hold the claim's entry.
test("an overlay plan refuses a lower holding the claim's entry or a tree the run writes, and keeps a read-only tree and a configured file inside it", () => {
  const checkout = "/srv/checkouts/project";
  const layered = (input: Partial<PlanInput>) =>
    plan({
      at: "/home/example/project",
      workspace: { kind: "overlay", lower: checkout },
      root: ROOT,
      needed: [ROOT],
      ...input,
    });

  expect(layered({ workspace: { kind: "overlay", lower: "/" } })).toEqual({
    refused: "the workspace / holds the claim's entry /home",
  });
  expect(layered({ needed: [ROOT, `${checkout}/.cache`] })).toEqual({
    refused: `the workspace ${checkout} holds ${checkout}/.cache, which the run writes`,
  });
  expect(
    layered({
      readOnly: [`${checkout}/node_modules/verbatim`],
      configured: [{ from: `${checkout}/compact.md`, at: `${checkout}/compact.md` }],
    }),
  ).toMatchObject({
    entry: "/home",
    rebind: [{ from: checkout, at: checkout, readOnly: true }],
  });
});

// The interpreter running verbatim is read, never written, so a checkout holding it (a runtime installed in the
// project) is an acceptable lower; pinned through the trees a host fence needs, since a restack once moved the
// interpreter among the written trees and only the shape case above noticed.
test("an overlay plan accepts a lower holding the interpreter running verbatim and binds the lower read-only", () => {
  const lower = dirname(realpathSync(process.execPath));
  const made = planFor({
    at: "/home/example/project",
    workspace: { kind: "overlay", lower },
    root: ROOT,
    ...treesFor("bwrap", { writable: [ROOT], readOnly: [], configured: [] }),
  });

  expect("refused" in made).toBe(false);
  expect("rebind" in made ? made.rebind : []).toContainEqual({
    from: lower,
    at: lower,
    readOnly: true,
  });
});

// The filesystem a fence shows a run, as a derive at the sandbox's placement reads it: over the host with the plan's
// entry and the backend's remade entries fresh, the rebinds, the bundle and the workspace's directory at the claim
// (the tree it binds, or the lower it layers, which a derive reads where the run's writes never land); over an
// image with the table it binds, the bundle and the workspace (nothing fresh to spell); nothing under none.
test("placementMounts gives a host table with the plan's entry fresh and the bound tree or the layered lower at the claim, an image table without fresh entries, and nothing under none", () => {
  const skills = { from: "/w/team/.agents/skills", at: "/w/team/.agents/skills" };
  const mounts = {
    writable: ["/sandbox"],
    readOnly: ["/pkg"],
    configured: [skills],
    bundle: { from: "/opt/verbatim", at: "/sandbox/package" },
  };
  // The plans as the planner makes them over these mounts, each fence's own fresh entries given as `treesFor` gives
  // them, no PATH searched; the placement's fresh list is the fence's own with a claim shown, /tmp covered under a
  // mount namespace.
  const planned = (workspace: PlannedWorkspace, fresh: PlanInput["fresh"]): RootPlan => {
    const plan = planFor({
      at: "/w/team/app",
      workspace,
      root: "/sandbox",
      needed: mounts.writable,
      readOnly: mounts.readOnly,
      searched: [],
      configured: mounts.configured,
      fresh,
    });
    if ("refused" in plan) throw new Error(plan.refused);

    return plan;
  };
  const bound = planned({ kind: "bind", tree: "/sandbox/workspace" }, []);
  const layered = planned({ kind: "overlay", lower: "/srv/checkouts/app" }, ["/dev"]);
  const lower = { from: "/srv/checkouts/app", at: "/srv/checkouts/app" };

  expect(placementMounts("bwrap", "/w/team/app", layered, mounts)).toEqual({
    base: "host",
    fresh: ["/w", "/dev", "/tmp"],
    binds: [
      lower,
      skills,
      { from: "/opt/verbatim", at: "/sandbox/package" },
      { from: "/srv/checkouts/app", at: "/w/team/app" },
    ],
  });
  expect(placementMounts("unshare", "/w/team/app", bound, mounts)).toEqual({
    base: "host",
    fresh: ["/w", "/tmp"],
    binds: [
      skills,
      { from: "/opt/verbatim", at: "/sandbox/package" },
      { from: "/sandbox/workspace", at: "/w/team/app" },
    ],
  });
  // The image's table is the plan's own rebinds, its whole table: the trees, the configured path, the lower's own
  // read-only bind, then the bundle and the workspace.
  const image = placementMounts(
    "container",
    "/w/team/app",
    planned({ kind: "overlay", lower: "/srv/checkouts/app" }, "root"),
    mounts,
  );
  expect(image).toEqual({
    base: "image",
    binds: [
      { from: "/sandbox", at: "/sandbox" },
      { from: "/pkg", at: "/pkg" },
      lower,
      skills,
      { from: "/opt/verbatim", at: "/sandbox/package" },
      { from: "/srv/checkouts/app", at: "/w/team/app" },
    ],
  });
  expect(image !== undefined && "fresh" in image).toBe(false);
  expect(placementMounts("none", "/w/team/app", bound, mounts)).toBeUndefined();
});

// Only a tree the fence binds shows anything: a read-only PATH entry above the lower, outside the fresh entry, is the
// host's own tree inside the fence, writable, so the lower keeps its read-only bind though the table left it out as
// shown; the same parent under the entry is bound read-only and shows the lower, which then needs none. Real
// directories, since the table reads this host to see one tree show another's place.
test.skipIf(!CLAIMABLE)(
  "a read-only parent outside the fresh entry does not stand in for the lower's bind; one bound under the entry does",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-lower-test-"));
    const projects = join(realpathSync(scratch.path), "projects");
    const app = join(projects, "app");
    mkdirSync(app, { recursive: true });
    const layered = (at: string) =>
      plan({
        at,
        workspace: { kind: "overlay", lower: app },
        root: LINKED_ROOT,
        needed: [LINKED_ROOT],
        searched: [{ from: projects, at: projects }],
      });

    expect(layered(OUTSIDE_CLAIM)).toMatchObject({
      rebind: [{ from: app, at: app, readOnly: true }],
    });
    expect(layered(LINKED_CLAIM)).toMatchObject({
      rebind: [
        { from: LINKED_ROOT, at: LINKED_ROOT, readOnly: false },
        { from: projects, at: projects, readOnly: true },
      ],
    });
  },
);
