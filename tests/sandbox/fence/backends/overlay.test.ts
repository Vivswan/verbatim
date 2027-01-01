// An overlay over a caller's directory is the kernel's doing under each tool's own form (bwrap's --tmp-overlay,
// an overlay mount with userxattr in the unshare prelude, a runtime's local volume of type overlay), which no argv
// test shows: a program inside the fence must read the lower's files at the claim, write, overwrite, rename and
// remove there, see its own writes, and leave the caller's directory byte for byte as it was. Each backend is
// measured here, never assumed. One whose overlay control the host refuses (its tool absent, a namespace or a
// mount the kernel refused, an overlay flag a tool predating it lacks) is read as that refusal, so the test never
// skips and never guesses; a control that broke is a finding. What the backend needs under the plan's upper is
// prepared before the run and released after it, as the sandbox does.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AUTO_ORDER, probeFence } from "../../../../src/sandbox/fence/select/pick.ts";
import { planFor, treesFor } from "../../../../src/sandbox/fence/select/plan.ts";
import type { Placing } from "../../../../src/sandbox/fence/select/records.ts";
import { runCollected } from "../../../../src/sandbox/process/util.ts";
import { SANDBOX_CAP } from "../../../helpers/host/constants.ts";
import { treeSnapshot } from "../../../helpers/host/fs.ts";
import { HOST_REFUSALS } from "../../process/fixtures.ts";
import {
  BUNDLE_DIR,
  claimable,
  claimUnderTemp,
  mountsOf,
  overlayReading,
  refusalOf,
  refusedRemoval,
  TEMP,
} from "./fixtures.ts";

setDefaultTimeout(SANDBOX_CAP);

// Two claims: one under an entry of its own, and one under the temp directory's entry, which the fence covers while
// the temp root, the stage and the lower all stand beneath it (a prelude that bound the lower by its absolute path
// after the cover found an empty stage there); the second is one the planner holds only under an entry the host's
// root does not provide, and skips by name otherwise.
const UNDER_TEMP = claimUnderTemp("verbatim-overlay-claim");
const CLAIMS: readonly [name: string, at: string, claimable: boolean][] = [
  ["under an entry of its own", "/home/example/project", true],
  [
    "under the temp directory's entry",
    UNDER_TEMP,
    claimable(UNDER_TEMP, { kind: "overlay", lower: join(UNDER_TEMP, "..", "lower") }),
  ],
];

// The program run inside, at the claim: the lower's file read, a file made, the lower's overwritten, one renamed,
// one removed, a write through the link spelling the lower's own path absolutely (one that creates nothing, so a
// path left writable would show as the write landing) and what that link then reads, then what the directory lists
// and the two texts read back; one JSON line out.
const PROBE = `
import { readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
const outcome = (step) => { try { return step(); } catch (error) { return error.code; } };
const read = readFileSync("read.txt", "utf8");
writeFileSync("new.txt", "created");
writeFileSync("over.txt", "overwritten");
renameSync("ren.txt", "renamed.txt");
unlinkSync("del.txt");
const throughLink = outcome(() => writeFileSync("self", "through the link", { flag: "r+" }));
process.stdout.write(JSON.stringify({
  read,
  listed: readdirSync(".").sort(),
  created: readFileSync("new.txt", "utf8"),
  over: readFileSync("over.txt", "utf8"),
  throughLink,
  self: outcome(() => readFileSync("self", "utf8")),
}) + "\\n");
`;

interface Scratch {
  readonly root: string;
  readonly lower: string;
  readonly script: string;
}

// A scratch root laid like a run's, with the bundle's mount point under it, and a directory standing in for a
// caller's checkout beside it, with the files the probe reads, overwrites, renames and removes, and a link spelling
// the checkout's own path absolutely, which a fence leaving that path writable would let a write through to the
// caller's file.
function scratchUnder(dir: string): Scratch {
  const root = join(dir, "root");
  const lower = join(dir, "checkout");
  const script = join(root, "probe.mjs");
  mkdirSync(join(root, BUNDLE_DIR), { recursive: true });
  mkdirSync(join(lower, "sub"), { recursive: true });
  writeFileSync(join(lower, "read.txt"), "alpha");
  writeFileSync(join(lower, "over.txt"), "beta");
  writeFileSync(join(lower, "ren.txt"), "gamma");
  writeFileSync(join(lower, "del.txt"), "delta");
  writeFileSync(join(lower, "sub", "c.txt"), "epsilon");
  symlinkSync(join(lower, "read.txt"), join(lower, "self"));
  writeFileSync(script, PROBE);

  return { root, lower, script };
}

for (const backend of AUTO_ORDER) {
  for (const [name, claim, claimable] of CLAIMS) {
    test.skipIf(!claimable)(
      `${backend.name} under ${backend.tool}: a caller's directory layered at a claim ${name} takes the run's writes above it and reads unchanged on this host, or the host refuses the fence by a reason it gave`,
      async () => {
        using dir = mkdtempDisposableSync(join(TEMP, "verbatim-overlay-test-"));
        const scratch = scratchUnder(dir.path);
        const before = treeSnapshot(scratch.lower);
        // The pick's control runs over a scratch root of its own, which the mounts take as the sandbox's would.
        const placing: Placing = {
          at: claim,
          workspace: { kind: "overlay", lower: scratch.lower },
          mounts: (root: string) => mountsOf(root),
        };

        // The control: the backend's own probe with the sandbox's tree bound at the claim decides whether this host
        // lets it fence a claim at all; a host refusal there is the reading. The layered probe must then pass, so a
        // refusal of the overlay's own form (a mount the kernel refused, a prelude that lost a program) is a finding,
        // never read as the host's.
        const alone = await probeFence(backend, {
          placing: { ...placing, workspace: { kind: "bind" } },
        });
        if (!alone.works && HOST_REFUSALS.has(alone.kind)) {
          expect(alone).toMatchObject({ fence: backend.name, tool: backend.tool, works: false });
          return;
        }
        if (!alone.works)
          throw new Error(`a control broke under ${backend.tool}: ${refusalOf(alone)}`);
        const layered = await probeFence(backend, { placing });
        const overlay = await overlayReading(backend, dir.path);
        if (overlay.kind === "unmounted") {
          // A tool or kernel that mounts no overlay in this shape (the flag absent, setuid, the filesystem not
          // built) refuses the layered probe by its own exit: the reading here.
          expect(layered.works).toBe(false);
          expect(!layered.works && HOST_REFUSALS.has(layered.kind)).toBe(true);
          return;
        }
        if (overlay.kind === "unremovable") {
          // A kernel that takes the mount and refuses the whiteout fails the placement control at its own removal
          // step, by the code the remover met: the reading here, apart from any other broken control.
          if (layered.works) {
            throw new Error(
              `${backend.tool} fences a layered directory where its overlay refuses a removal (${overlay.code})`,
            );
          }
          expect(refusedRemoval(layered, overlay)).toBe(true);
          return;
        }
        if (!layered.works) {
          throw new Error(
            `${backend.tool} fences a bound tree at the claim but not a layered directory: ${refusalOf(layered)}`,
          );
        }

        const mounts = mountsOf(scratch.root);
        const plan = planFor({
          at: claim,
          workspace: { kind: "overlay", lower: scratch.lower },
          root: scratch.root,
          ...treesFor(backend.name, mounts),
        });
        if ("refused" in plan) throw new Error(`no plan for ${claim}: ${plan.refused}`);
        backend.prepare(plan);

        const argv = backend.wrap({
          script: scratch.script,
          args: [],
          cwd: claim,
          plan,
          mounts,
        });
        try {
          const result = await runCollected(argv, {
            cwd: scratch.root,
            env: { ...process.env, LC_ALL: "C" },
          });

          expect(result.stderr).toBe("");
          expect(result.code).toBe(0);
          // Every fence binds the lower read-only at its own path (the host fences over the host's tree, the image
          // through the plan's table), so the self-link reads the caller's file and a write through it is refused.
          // The host's read.txt stays alpha (the snapshot below).
          expect(JSON.parse(result.stdout)).toEqual({
            read: "alpha",
            listed: ["new.txt", "over.txt", "read.txt", "renamed.txt", "self", "sub"],
            created: "created",
            over: "overwritten",
            throughLink: "EROFS",
            self: "alpha",
          });
        } finally {
          backend.release(plan);
        }
        expect(treeSnapshot(scratch.lower)).toEqual(before);
      },
    );
  }
}
