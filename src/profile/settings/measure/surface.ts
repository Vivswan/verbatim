// The settings surface as the build measures it: the vendor's published schema and pages fetched and digested, the
// candidates they name filtered by the pinned binary's bytes, and each one laid in the harness's settings file of a
// scope and run inside one sandbox per scope, put back to its laid state before every run, so the control and every
// probe share one placement and only the setting's own effect reads as a change. The runs are driven in the
// plug-in's report mode, so the binary's own word on a file it did not load reaches stderr.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Harness, SettingsSpec } from "../../../harnesses/contract/harness/harness.ts";
import type {
  Binary,
  Placement,
  PlacementRoot,
} from "../../../harnesses/contract/records/records.ts";
import type { PickedFence } from "../../../sandbox/fence/select/records.ts";
import { sandboxPlacement } from "../../../sandbox/process/home.ts";
import { openPickedSandbox, type Sandbox } from "../../../sandbox/process/run.ts";
import type { JsonObject } from "../../../shared/json.ts";
import { settledInOrder } from "../../build/pool.ts";
import { markLive, rendererOf } from "../../measure/slots.ts";
import {
  laidText,
  liveRequestOf,
  openingTurn,
  runTurn,
  TurnExitError,
  type TurnOutcome,
} from "../../probe/runner/run.ts";
import type { TurnValues } from "../../store/records.ts";
import { SCOPES, type Scope, type SettingsProfile } from "../read/records.ts";
import { namesCarried } from "./binary.ts";
import { stableLeaves } from "./classify.ts";
import { laidState } from "./laid.ts";
import { candidatesOf, type FetchText } from "./schema.ts";
import { candidateName, measureSettings, type ProbeReading, type ScopeProbe } from "./stage.ts";

// How many candidates one batch lays together: small enough that a failed batch bisects in four steps.
const BATCH = 16;

// What one scope's control file holds: no file at all for the user scope (the harness's own default), an empty
// object elsewhere, so the file's presence in the workspace (a git status line) is in the control too.
const EMPTY_FILE: JsonObject = {};

// A placement with no tree, so the base suite's file list is read for its paths alone.
const PATHS_PLACEMENT: Placement = { home: "", userHome: "", workspace: "", tree: "" };

// How a laid file's root is spelled in a stored report, as the profile's slot markers spell the same roots: the
// binary names the file by its path in the sandbox, which no two builds share.
const ROOT_MARKERS: Readonly<Record<PlacementRoot, string>> = {
  home: "{home}",
  userHome: "{userHome}",
  workspace: "{cwd}",
};

/** What the surface's measurement runs on. */
export interface SurfaceInput {
  readonly plugin: Harness;
  readonly spec: SettingsSpec;
  readonly binary: Binary;
  readonly model: string;
  readonly provider?: string;
  readonly fence: PickedFence;

  /** The sandboxes stay open on this stack until the build is done. */
  readonly sandboxes: AsyncDisposableStack;

  /** Runs one leaf under the fence pool's permits. */
  permit<T>(leaf: () => Promise<T>): Promise<T>;

  /** The wire leaves the build's own runs disagreed on or varied by its grammar, which no reading counts. */
  readonly unstable: readonly string[];

  readonly fetchText: FetchText;
  readonly notice: (line: string) => void;
}

// The one sandbox a scope's runs share, laid with the base suite's files.
async function scopeSandbox(input: SurfaceInput): Promise<Sandbox> {
  const [base] = input.plugin.probe(input.model);
  if (base === undefined) throw new Error(`${input.plugin.name} declares no probe suite`);

  return input.sandboxes.use(
    await openPickedSandbox(input.fence, {
      harness: input.plugin,
      homeLayout: "default",
      binary: input.binary,
      model: input.model,
      ...(input.provider === undefined ? {} : { provider: input.provider }),
      files: (placement: Placement) => base.files(placement).map(laidText),
      configured: [],
    }),
  );
}

// Where a scope's settings file sits on this host for `sandbox`: under the sandbox's home or its laid tree.
function filePath(sandbox: Sandbox, spec: SettingsSpec, scope: Scope): string {
  const file = spec.files[scope];
  const root = file.root === "workspace" ? sandbox.tree : sandbox[file.root];

  return join(root, file.path);
}

// One scope's instrument: a probe that puts the sandbox back to its laid state, lays `settings` in the scope's file
// (none for `undefined`), runs the base suite's opening turn on a fresh session in report mode, and reads the
// request and stderr back, or the binary's own words where it exited on the file; the control is the probe at the
// scope's empty file.
async function scopeProbe(
  input: SurfaceInput,
  scope: Scope,
  unstable: readonly string[],
): Promise<ScopeProbe> {
  const sandbox = await scopeSandbox(input);
  // Every run starts from the laid state, in every scope alike: the user home (the harness home is under it, the
  // layout being the default), the laid tree and the sandbox's temp directory as the sandbox opened them, so what
  // one run wrote (a session, a directory at a path a laid value named) is no later candidate's effect.
  const state = input.sandboxes.use(laidState([sandbox.userHome, sandbox.tree, sandbox.tempDir]));
  const placement = sandboxPlacement(sandbox);
  const [base] = input.plugin.probe(input.model);
  if (base === undefined) throw new Error(`${input.plugin.name} declares no probe suite`);

  const { turn, scripted } = openingTurn(base, placement);
  const file = input.spec.files[scope];
  const path = filePath(sandbox, input.spec, scope);
  // The binary's words name the file by its sandbox path; the stored report spells it by the root's marker, so a
  // rebuild reads the same report and no drift.
  const spelled = (text: string): string =>
    text.replaceAll(path, `${ROOT_MARKERS[file.root]}/${file.path}`);
  // One session id for every run of the scope, its files gone with the restore, so each run opens the session
  // afresh and the control differs from a probe by the settings file alone: the session's own leaves (its id in the
  // head and the metadata) would otherwise differ on every run and read as every setting's effect.
  const sessionId = input.plugin.session.mint();
  const render = rendererOf(input.plugin);
  const probe = async (settings: JsonObject | undefined): Promise<ProbeReading> => {
    state.restore();
    if (settings !== undefined) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, input.spec.encode(settings));
    }
    let outcome: TurnOutcome;
    try {
      outcome = await runTurn(sandbox, turn, sessionId, scripted, `settings ${scope}`, "report");
    } catch (error) {
      if (error instanceof TurnExitError) {
        return { kind: "exited", report: spelled(error.stderr.trim()) };
      }

      throw error;
    }
    const [call] = outcome.scriptedCalls;
    if (call === undefined) {
      throw new Error(`settings ${scope}: the opening turn drew no model call`);
    }

    // The request as the probe stage keeps one: every slot value the fence read (the workspace, the harness home,
    // the temp directory, the day) stands as its marker, so an op that embeds a path stores the marker, a derive
    // fills it for its own placement, and two builds store one text.
    const { slots } = outcome.run;
    if ("refusal" in slots) {
      throw new Error(`settings ${scope}: a slot rule refused inside the fence: ${slots.refusal}`);
    }
    const values: TurnValues = {
      read: slots.values,
      pinned: input.plugin.session.pinned?.(sandbox.userHome, sessionId) ?? {},
    };
    const live = markLive(liveRequestOf(call), values, render, ["turn"]);

    return {
      kind: "request",
      request: { query: live.query, headers: live.headers, body: live.body },
      stderr: spelled(outcome.run.stderr),
    };
  };
  const controlRun = async (): Promise<JsonObject> => {
    const reading = await probe(scope === "user" ? undefined : EMPTY_FILE);
    if (reading.kind === "exited") {
      throw new Error(`settings ${scope}: the control run exited: ${reading.report}`);
    }

    return reading.request;
  };
  const control = await controlRun();
  // The control is read twice: a leaf the two readings disagree in beyond the build's own unstable set is one the
  // scope's sandbox moves on its own, and would read as every setting's effect.
  const again = await controlRun();
  const moved = stableLeaves(control, again, unstable);
  if (moved.length > 0) {
    throw new Error(
      `settings ${scope}: two control runs disagree at ${moved.join(", ")}, leaves the build's unstable set does not name`,
    );
  }

  return { control, probe };
}

/**
 * The settings surface of `input.plugin`'s binary under `input.model`: the published sources fetched and digested,
 * the candidates filtered by the binary's bytes, and every candidate measured in each scope's own sandbox.
 *
 * @throws {Error} a source cannot be fetched or read, the binary's bytes lack the plug-in's marker, a scope's
 *   control run exited or its two control runs disagree beyond the unstable set, or a run drew no model call
 */
export async function measureSurface(input: SurfaceInput): Promise<SettingsProfile> {
  const { spec, notice } = input;
  const published = await spec.published(input.fetchText);
  const candidates = candidatesOf(published.schema, published.pages);
  const names = candidates.flatMap((candidate) => {
    const name = candidateName(candidate);

    return name === undefined ? [] : [name];
  });
  const scanned = spec.scanned?.(input.binary) ?? input.binary.path;
  const carried = await namesCarried(scanned, names, spec.marker);
  notice(
    `settings: ${candidates.length} candidates from ${published.sources.length} sources, ${carried.size} names carried by the binary`,
  );

  // Each scope's instrument is set up under one permit (its sandbox and two control runs), and every probe after
  // runs under a permit of its own, so the settings runs hold to the fence's bound as the probe stage's leaves do;
  // the three setups settle together, so a failed one throws after the others are open and owned by the stack.
  let runs = 0;
  const counted = async (scope: Scope): Promise<[Scope, ScopeProbe]> => {
    const probe = await input.permit(() => scopeProbe(input, scope, input.unstable));

    return [
      scope,
      {
        control: probe.control,
        probe: (settings) => {
          runs += 1;

          return input.permit(() => probe.probe(settings));
        },
      },
    ];
  };
  const scopes = Object.fromEntries(await settledInOrder(SCOPES.map(counted))) as Record<
    Scope,
    ScopeProbe
  >;
  let entries: SettingsProfile["entries"];
  try {
    entries = await measureSettings({
      scopes,
      unstable: input.unstable,
      candidates,
      carried,
      reports: (stderr) => spec.rejections(stderr),
      batch: BATCH,
    });
  } finally {
    notice(`settings: ${runs} probe runs over three scopes`);
  }

  const [base] = input.plugin.probe(input.model);
  const placement = base === undefined ? [] : base.files(PATHS_PLACEMENT).map((file) => file.path);

  return {
    sources: published.sources,
    coverage: { situations: ["opening"], scopes: [...SCOPES], placement },
    entries,
  };
}
