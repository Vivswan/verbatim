// A read-only mount is the kernel's doing under each tool's own flags (bwrap's --ro-bind, util-linux's recursive
// read-only rbind, a runtime's readonly option), which no argv test shows: a program inside the fence must read the
// configured source through its spelling, fail to write under it, and still write under the tree beside it. Each
// backend is measured here, never assumed. One whose controls pass without the configured mount must pass them
// with it and then honor it; one the host refuses (its tool absent, a namespace or a mount the kernel refused) is
// read as that refusal, so the test never skips and never guesses; a control that broke, or a backend that passes
// alone and fails with the mount, is a finding.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Rebind } from "../../../../src/harnesses/contract/records/records.ts";
import type { Fence } from "../../../../src/profile/store/records.ts";
import { AUTO_ORDER, probeFence } from "../../../../src/sandbox/fence/select/pick.ts";
import { planFor, treesFor } from "../../../../src/sandbox/fence/select/plan.ts";
import type { FenceMounts, FenceProbe } from "../../../../src/sandbox/fence/select/records.ts";
import { packageRoot, runCollected } from "../../../../src/sandbox/process/util.ts";
import { SANDBOX_CAP } from "../../../helpers/host/constants.ts";
import { HOST_REFUSALS, OUTSIDE_ENTRY } from "../../process/fixtures.ts";

setDefaultTimeout(SANDBOX_CAP);

// The claim sits under the temp directory's entry, which the fence makes fresh, so the configured source under that
// entry is bound there at its own place (a spelling apart from its source is a link the plan refuses).
const CLAIM_UNDER_TEMP = join(tmpdir(), "verbatim-read-only-claim");

const MARKER = "the configured source\n";
const OUTSIDE_MARKER = "the source under a remade entry\n";
// What a write to the configured file under /dev meets inside each fence: bound read-only where the fence makes
// /dev fresh (bwrap's own, the image's root), the host's own writable file under unshare, which leaves /dev as it is.
const REMADE_WRITE: Readonly<Record<Fence, string>> = {
  bwrap: "EROFS",
  unshare: "written",
  container: "EROFS",
  none: "",
};
// The bundle's directory under the scratch root, where a run has verbatim's own package stand.
const BUNDLE_DIR = "package";

// The program run inside: the marker read through the configured spelling, a write under it, whose error code is
// the reading, then one under the tree, which must land, and the file under the remade entry read and written
// where given, its error code the reading too; one JSON line out.
const PROBE = `
import { readFileSync, writeFileSync } from "node:fs";
const [marker, under, tree, outside] = process.argv.slice(2);
const read = readFileSync(marker, "utf8");
let refused = "written";
try { writeFileSync(under, "x"); } catch (error) { refused = error.code; }
writeFileSync(tree, "y");
const remade = outside === "" ? "" : readFileSync(outside, "utf8");
let remadeRefused = "";
if (outside !== "") { try { writeFileSync(outside, "x"); remadeRefused = "written"; } catch (error) { remadeRefused = error.code; } }
process.stdout.write(JSON.stringify({ read, refused, remade, remadeRefused }) + "\\n");
`;

interface Scratch {
  readonly root: string;
  readonly tree: string;
  readonly other: string;
  readonly script: string;
}

// A scratch root laid like a run's: the tree the claim shows, a directory standing in for a caller's configured
// one with a hand-authored marker, and the probe beside them, under the root every fence mounts.
function scratchUnder(dir: string): Scratch {
  const root = join(dir, "root");
  const tree = join(root, "tree");
  const other = join(dir, "other");
  const script = join(root, "probe.mjs");
  mkdirSync(tree, { recursive: true });
  mkdirSync(join(root, BUNDLE_DIR));
  mkdirSync(other);
  writeFileSync(join(other, "marker"), MARKER);
  writeFileSync(script, PROBE);

  return { root, tree, other, script };
}

// The mounts over `root`: the pick's own scratch root during a control, the test's root during the probe; the bundle
// at its own path under the root, as a run's mount table has it.
function mountsOf(root: string, configured: readonly Rebind[]): FenceMounts {
  return {
    writable: [root],
    readOnly: [],
    configured,
    bundle: { from: packageRoot(), at: join(root, BUNDLE_DIR) },
  };
}

function refusalOf(probe: FenceProbe): string {
  return probe.works ? "" : `${probe.kind}: ${probe.reason}`;
}

// One writable bind under each fence over the host's tree, on the flags the backend's own control is refused on
// (its namespaces, bwrap's fresh /dev and /proc, unshare's tmpfs stage), apart from any read-only mount this change
// adds; a container's runtime refuses by its absence alone, so the image's fence has none.
const WRITABLE_BIND: Readonly<
  Partial<Record<Fence, (src: string, dst: string, stage: string) => readonly string[]>>
> = {
  bwrap: (src, dst) => [
    "bwrap",
    "--unshare-net",
    "--die-with-parent",
    "--cap-drop",
    "ALL",
    "--bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--bind",
    src,
    dst,
    "--",
    process.execPath,
    "-e",
    "",
  ],
  unshare: (src, dst, stage) => [
    "unshare",
    "--user",
    "--map-current-user",
    "--keep-caps",
    "--net",
    "--mount",
    "--propagation",
    "unchanged",
    "sh",
    "-c",
    'mount --rbind "$1" "$2" && mount -t tmpfs tmpfs "$3"',
    "sh",
    src,
    dst,
    stage,
  ],
};

// Whether the host lets the fence make one writable bind: a placement the backend reports refused while this passes
// is a regression read as a host refusal.
async function writableBind(
  fence: Fence,
  src: string,
  dst: string,
  stage: string,
): Promise<boolean> {
  const argv = WRITABLE_BIND[fence]?.(src, dst, stage);
  if (argv === undefined) return false;

  const result = await runCollected(argv, { cwd: src, env: { ...process.env, LC_ALL: "C" } });
  return result.code === 0;
}

for (const backend of AUTO_ORDER) {
  test(`${backend.name} under ${backend.tool}: the configured source reads through its spelling, a write under it fails with EROFS, one under the tree lands, or the host refuses the fence by a reason it gave`, async () => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "verbatim-read-only-test-"));
    const scratch = scratchUnder(dir.path);
    const other = realpathSync(scratch.other);
    const configured: Rebind[] = [{ from: other, at: other }];
    const placing = (binds: readonly Rebind[]) => ({
      at: CLAIM_UNDER_TEMP,
      mounts: (root: string) => mountsOf(root, binds),
    });

    // The control: the backend's own probes without the configured mount decide whether the host lets it fence a
    // claim at all; a host refusal there is the reading.
    const alone = await probeFence(backend, { placing: placing([]) });
    if (!alone.works && alone.kind === "absent") return;
    if (!alone.works && HOST_REFUSALS.has(alone.kind)) {
      expect(alone).toMatchObject({ fence: backend.name, tool: backend.tool, works: false });
      const bindDst = join(dir.path, "bind");
      const stage = join(dir.path, "stage");
      mkdirSync(bindDst);
      mkdirSync(stage);
      expect(await writableBind(backend.name, scratch.tree, bindDst, stage)).toBe(false);
      return;
    }
    if (!alone.works) throw new Error(`a control broke under ${backend.tool}: ${refusalOf(alone)}`);

    const withMount = await probeFence(backend, { placing: placing(configured) });
    if (!withMount.works) {
      throw new Error(
        `${backend.tool} fences the claim alone but not with a read-only mount: ${refusalOf(withMount)}`,
      );
    }

    // A file under the entry bwrap remakes is bound at its spelling there, the image's fence binds it, unshare
    // leaves it the host's: each fence's own reading of a write to it is pinned.
    using remade =
      OUTSIDE_ENTRY === undefined
        ? undefined
        : mkdtempDisposableSync(join(OUTSIDE_ENTRY, "verbatim-read-only-test-"));
    const outside = remade === undefined ? "" : join(realpathSync(remade.path), "marker");
    if (outside !== "") writeFileSync(outside, OUTSIDE_MARKER);
    const shown = outside === "" ? configured : [...configured, { from: outside, at: outside }];
    const mounts = mountsOf(scratch.root, shown);
    const plan = planFor({
      at: CLAIM_UNDER_TEMP,
      tree: scratch.tree,
      root: scratch.root,
      ...treesFor(backend.name, mounts),
    });
    if ("refused" in plan) throw new Error(`no plan for ${CLAIM_UNDER_TEMP}: ${plan.refused}`);

    const argv = backend.wrap({
      script: scratch.script,
      args: [`${other}/marker`, `${other}/written`, `${CLAIM_UNDER_TEMP}/written`, outside],
      cwd: CLAIM_UNDER_TEMP,
      plan,
      mounts,
    });
    const result = await runCollected(argv, {
      cwd: scratch.tree,
      env: { ...process.env, LC_ALL: "C" },
    });

    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      read: MARKER,
      refused: "EROFS",
      remade: outside === "" ? "" : OUTSIDE_MARKER,
      remadeRefused: outside === "" ? "" : REMADE_WRITE[backend.name],
    });
    expect(existsSync(join(scratch.tree, "written"))).toBe(true);
    expect(readdirSync(scratch.other)).toEqual(["marker"]);
  });
}
