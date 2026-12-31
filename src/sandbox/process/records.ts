// The sandbox's shapes: what a run is opened with, where it lives, what one run inside it takes, and what it
// leaves behind. The two fenced programs' inputs and results are here too, with the one decoder each side of that
// process boundary reads its file through, since both sides read the same four records.

import { Option, Schema } from "effect";
import type { CommandOutput, Harness } from "../../harnesses/contract/harness/harness.ts";
import type {
  Binary,
  HomeRoot,
  Placement,
  PlacementPath,
  Rebind,
  Turn,
} from "../../harnesses/contract/records/records.ts";
import type { SlotValues } from "../../profile/measure/slots.ts";
import type { Fence } from "../../profile/store/records.ts";
import type { Recorded, ScriptedTurn } from "../../recorder/records.ts";
import type { Metrics } from "../../request/records.ts";
import { EXACT, isNetworkCheck } from "../fence/control/network.ts";
import type { FenceChoice, NetworkCheck } from "../fence/select/records.ts";

// The protocol files as JSON spells them, each held to the record it carries: a record is written as the file's
// fields alone (a field of the caller's own, an id on a turn, say, stays on the caller's side), and a text that is
// not JSON, or carries a key no field names or a value of another kind, is no input and no result, so a program
// reads nothing it was not handed and the outer process takes nothing a program did not write.
const FenceSchema = Schema.Literals([
  "bwrap",
  "unshare",
  "container",
  "none",
]) satisfies Schema.Schema<Fence>;
const BinarySchema = Schema.Struct({
  path: Schema.String,
  version: Schema.String,
  root: Schema.optional(Schema.String),
}) satisfies Schema.Schema<Binary>;
const PathsSchema = Schema.Struct({
  home: Schema.String,
  workspace: Schema.String,
  userHome: Schema.String,
  tree: Schema.String,
  root: Schema.String,
  configDir: Schema.String,
  tempDir: Schema.String,
  runtimeDir: Schema.String,
}) satisfies Schema.Schema<SandboxPaths>;
const TurnSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("user"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("compact") }),
]) satisfies Schema.Schema<Turn>;
const MetricsSchema = Schema.Struct({
  input_tokens: Schema.Number,
  output_tokens: Schema.Number,
  cache_read_tokens: Schema.Number,
  cache_write_tokens: Schema.Number,
  reasoning_tokens: Schema.Number,
}) satisfies Schema.Schema<Metrics>;
const ScriptedTurnSchema = Schema.Struct({
  text: Schema.String,
  tool_calls: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      arguments: Schema.JsonObject,
    }),
  ),
  stop: Schema.Literals(["end_turn", "tool_use", "max_tokens"]),
  usage: MetricsSchema,
}) satisfies Schema.Schema<ScriptedTurn>;
const ScriptedTurnsSchema = Schema.Array(ScriptedTurnSchema);
const SlotReadingSchema = Schema.Union([
  Schema.Struct({ values: Schema.Record(Schema.String, Schema.String) }),
  Schema.Struct({ refusal: Schema.String }),
]) satisfies Schema.Schema<SlotReading>;
// The control's reading, by the control module's own exact decoder; a declared schema writes it as it is.
const NetworkCheckSchema = Schema.declare(isNetworkCheck);
const ProcessTurnsSchema = Schema.optional(
  Schema.Array(Schema.Struct({ calls: Schema.Int, sessionHome: Schema.String })),
);
const RecorderSchema = Schema.Struct({
  url: Schema.String,
  log: Schema.String,
  check: Schema.optional(NetworkCheckSchema),
}) satisfies Schema.Schema<InsideRecorder>;
const RefusedSchema = Schema.Struct({
  outcome: Schema.Literal("refused"),
  os: Schema.String,
  failure: Schema.String,
}) satisfies Schema.Schema<InsideRefused>;
const InsideInputSchema = Schema.Struct({
  harness: Schema.String,
  binary: BinarySchema,
  model: Schema.String,
  provider: Schema.optional(Schema.String),
  fence: FenceSchema,
  paths: PathsSchema,
  logDirectory: Schema.String,
  run: Schema.Union([
    Schema.Struct({
      turn: TurnSchema,
      sessionId: Schema.String,
      turns: ScriptedTurnsSchema,
      drive: Schema.optional(Schema.Literal("report")),
    }),
    Schema.Struct({
      kind: Schema.Literal("process"),
      sessionId: Schema.String,
      segments: Schema.Array(Schema.Struct({ text: Schema.String, turns: ScriptedTurnsSchema })),
    }),
  ]),
  callsBefore: Schema.Int,
  zone: Schema.String,
  user: Schema.optional(Schema.String),
}) satisfies Schema.Schema<InsideInput>;
const InsideResultSchema = Schema.Union([
  RefusedSchema,
  Schema.Struct({
    outcome: Schema.Literal("ran"),
    os: Schema.String,
    recorder: RecorderSchema,
    slots: SlotReadingSchema,
    turns: ProcessTurnsSchema,
  }),
  Schema.Struct({
    outcome: Schema.Literal("stopped"),
    os: Schema.String,
    recorder: RecorderSchema,
    failure: Schema.String,
    slots: SlotReadingSchema,
    turns: ProcessTurnsSchema,
  }),
]) satisfies Schema.Schema<InsideResult>;
const CommandInputSchema = Schema.Struct({
  argv: Schema.Array(Schema.String),
  own: Schema.Record(Schema.String, Schema.String),
  timeout: Schema.Number,
  fence: FenceSchema,
  paths: PathsSchema,
  zone: Schema.String,
  user: Schema.optional(Schema.String),
}) satisfies Schema.Schema<CommandInput>;
const CommandResultSchema = Schema.Union([
  RefusedSchema,
  Schema.Struct({
    outcome: Schema.Literal("ran"),
    os: Schema.String,
    check: Schema.optional(NetworkCheckSchema),
    code: Schema.Int,
    stdout: Schema.String,
    stderr: Schema.String,
  }),
]) satisfies Schema.Schema<CommandResult>;
const RootOwnerSchema = Schema.Struct({
  pid: Schema.Int,
  start: Schema.NullOr(Schema.Int),
}) satisfies Schema.Schema<RootOwner>;
// The five files' codecs (`fileCodec`, below the types): a record written as the file's fields, a text read exactly.
/** The inner program's input file. */
export const insideInputFile: FileCodec<InsideInput> = fileCodec(InsideInputSchema);

/** The inner program's result file. */
export const insideResultFile: FileCodec<InsideResult> = fileCodec(InsideResultSchema);

/** The command program's input file. */
export const commandInputFile: FileCodec<CommandInput> = fileCodec(CommandInputSchema);

/** The command program's result file. */
export const commandResultFile: FileCodec<CommandResult> = fileCodec(CommandResultSchema);

/** The owner marker a sandbox root, and its runtime directory, holds. */
export const rootOwnerFile: FileCodec<RootOwner> = fileCodec(RootOwnerSchema);

/** One protocol file of the sandbox's: the text a record is written as, the file's fields alone, and the record a text reads as, or nothing where the text is not one. */
export interface FileCodec<Record> {
  write(record: Record): string;
  read(text: string): Record | undefined;
}

/** A turn's slot values as read where the harness ran, or the one refusal a rule made, carried as text so a live run stands and a derive refuses by it. */
export type SlotReading = { readonly values: SlotValues } | { readonly refusal: string };

/**
 * Where the sandbox lays the harness home: `default` is the plug-in's place under the user home, as the harness has it
 * when nothing names its home; `apart` is a directory of its own, for a placement whose harness home the caller
 * named, so a file laid under the user home's default tree never reaches it.
 */
export type HomeLayout = "default" | "apart";

/** A file laid under a root of the placement: its bytes, and its permission bits. */
export interface LaidFile extends PlacementPath {
  readonly kind: "file";
  readonly bytes: Uint8Array;
  readonly mode: number;
}

/** A file of the caller's placement laid under a root: the path it is copied from when the tree is made, and the permission bits it gets; nothing of it is read before every tree is walked. */
export interface LaidCopy extends PlacementPath {
  readonly kind: "copy";
  readonly from: string;
  readonly mode: number;
}

/** A symlink laid under a root of the placement: its text, relative to its own directory, since its target is laid too. */
interface LaidLink extends PlacementPath {
  readonly kind: "link";
  readonly link: string;
}

/** A directory laid under a root of the placement on its own, since nothing under it would make it. */
interface LaidDirectory extends PlacementPath {
  readonly kind: "directory";
}

/** One path the sandbox lays before the harness starts: a file's bytes, a copy of a caller's file, a symlink, or an empty directory. */
export type Laid = LaidFile | LaidCopy | LaidLink | LaidDirectory;

/** A path laid under one of the homes: the workspace is never laid from a caller's placement, the fence shows it as it stands. */
export type HomeLaid = Laid & { readonly root: HomeRoot };

/** The sandbox's own workspace, a tree under the temp root, shown at `claim` when one is named, else at its own path; `files` lays the homes and the tree. */
interface LaidWorkspace {
  readonly kind: "laid";
  readonly claim?: string;
  files(placement: Placement): readonly Laid[];
}

/** A caller's directory, `tree`, shown at `claim` under an upper that takes the run's writes, so nothing of it is copied and nothing reaches it; `files` lays the homes alone. */
export interface BoundWorkspace {
  readonly kind: "bound";
  readonly tree: string;
  readonly claim: string;
  files(placement: Placement): readonly HomeLaid[];
}

/** The workspace a sandbox's runs have, and what is laid under the placement's roots before the plug-in's seed. */
export type SandboxWorkspace = LaidWorkspace | BoundWorkspace;

/** What every sandbox runs: the plug-in, where its home sits, the binary, the model, the provider, and the paths its configuration names. */
export interface SandboxSetup {
  /** The plug-in to run. */
  readonly harness: Harness;

  /** Where the harness home sits in the tree. */
  readonly homeLayout: HomeLayout;

  /** The binary the plug-in runs, whose version requests.jsonl attributes every call to. */
  readonly binary: Binary;

  /** The model id the plug-in's environment asks for. */
  readonly model: string;

  /** The harness's provider identity the plug-in's environment runs under; absent, the launcher's own. */
  readonly provider?: string;

  /** The paths the launch's configuration names outside the placement, each from its real place at its configured spelling, shown read-only where a fence's fresh tree would hide it. */
  readonly configured: readonly Rebind[];
}

/** What a sandbox runs under a fence already picked with no path claimed: its own workspace, laid with the entries given. */
export interface PickedSandboxOptions extends SandboxSetup {
  /** The entries laid under the placement's roots before the plug-in's seed, given the directories made: files, links, and empty directories. */
  files(placement: Placement): readonly Laid[];
}

/** What a sandbox runs with when it picks its own fence: the fence to run through, the workspace its runs have, and where the pick's notice goes. */
export interface SandboxOptions extends SandboxSetup {
  /** The fence to run through, or the first that works here. */
  readonly fence: FenceChoice;

  /** The workspace: the sandbox's own, shown at the claim when one is named, or a caller's directory bound at the claim; the open refuses a claim no fence shows a tree at. */
  readonly workspace: SandboxWorkspace;

  /** Where a notice goes: the fence picked when none was named, or the real network left reachable. */
  readonly notice: (line: string) => void;
}

/**
 * The temp tree a sandbox owns: one root, removed whole when the sandbox is disposed, holding the placement's
 * homes, for a laid workspace its tree, and the harness's temp directory, and a short runtime directory beside it,
 * removed with it; the root and the runtime directory each hold the owner marker the next open's sweep reads.
 *
 * `tree` is the directory on this host holding the workspace's files, under the root when laid, the caller's own
 * when bound; `workspace` is the path the harness has them at, the claim when the run made one, else the tree itself.
 */
export interface SandboxPaths extends Placement {
  /** The canonical mkdtemp root the homes, a laid workspace's tree, and the temp directory are under; a bound workspace's tree is the caller's own directory, outside it. */
  readonly root: string;

  /** The user home's `.config`, which `XDG_CONFIG_HOME` names inside the fence. */
  readonly configDir: string;

  /** The sandbox's own temp directory, which `TMPDIR`, `TMP`, `TEMP`, and `BUN_TMPDIR` name inside the fence, so what the harness makes there goes with the root. */
  readonly tempDir: string;

  /** The sandbox's own runtime directory, which a harness's socket variable names inside the fence: a short name under `XDG_RUNTIME_DIR`, else `/tmp`, else the OS temp directory; the launcher that binds a socket there judges the path's length. */
  readonly runtimeDir: string;
}

/** A kind of temp root a sandbox owns, which the next open's sweep tells a sibling of each by. */
export interface RootKind {
  /** The prefix the kind's names open with, mkdtemp's characters after it. */
  readonly prefix: string;

  /** The noun a removal is named under on stderr. */
  readonly noun: string;
}

/** The process that opened a sandbox's temp root, the sandbox root or the runtime directory, as the root's owner marker records it, which the next open's sweep reads. */
export interface RootOwner {
  /** The pid that opened the root. */
  readonly pid: number;

  /** The start time procfs gives that pid, in clock ticks since boot, so a pid reused since is not mistaken for the owner; null where the platform gives none, and liveness alone tells. */
  readonly start: number | null;
}

/** One run inside an open sandbox: the turn to take, the session it continues, what the recorder answers, and, for a user turn of a settings probe, `report`: the plug-in's settings spec drives it so the binary's own settings report reaches stderr. */
export interface RunInput {
  readonly turn: Turn;
  readonly sessionId: string;
  readonly turns: readonly ScriptedTurn[];
  readonly drive?: "report";
}

/** One user turn of a process run: the text typed, and what the recorder answers until the next. */
interface ProcessSegment {
  readonly text: string;
  readonly turns: readonly ScriptedTurn[];
}

/**
 * One process run inside an open sandbox: the plug-in's continuous run started on a session that holds nothing yet,
 * fed every segment's text in order, the recorder answering from one queue; the session's files are copied aside
 * after each turn, so the session as it stood between two turns can be read.
 */
export interface ProcessRunInput {
  readonly kind: "process";
  readonly sessionId: string;
  readonly segments: readonly ProcessSegment[];
}

/** What one turn of a process run left: the recorder's call count once it was answered, and a copy of the session's files as they stood then, under a root laid out as the harness home. */
export interface ProcessTurn {
  readonly calls: number;
  readonly sessionHome: string;
}

/** What one run left behind. */
export interface SandboxRun {
  /** The temp tree the run happened in. */
  readonly paths: SandboxPaths;

  /** The fence it ran through. */
  readonly fence: Fence;

  /** The operating system seen inside the fence, `platform release`. */
  readonly os: string;

  /** The recorder's origin inside the fence; the harness's calls went here. */
  readonly recorderUrl: string;

  /** The control the fence passed before the harness ran; absent under `none`, which makes no claim. */
  readonly check: NetworkCheck | undefined;

  /** The calls the recorder logged for this run, in arrival order; none where the harness called no model. */
  readonly calls: readonly Recorded[];

  /** The turn's slot values as read inside the fence, where the harness ran, or the rule's refusal. */
  readonly slots: SlotReading;

  /** The inner program's exit: 0 when the plug-in's resume or compact resolved. */
  readonly exitCode: number;

  /** What the inner program and the harness wrote to stdout. */
  readonly stdout: string;

  /** What they wrote to stderr; a failed plug-in's reason is here. */
  readonly stderr: string;

  /** requests.jsonl, every call raw and parsed. */
  readonly requestsLog: string;
}

/** What a process run left: the run, and one record per turn the process was fed. */
export interface ProcessRun extends SandboxRun {
  readonly turns: readonly ProcessTurn[];
}

/**
 * One command of the sandbox's binary run inside an open sandbox, from its workspace: the binary's arguments (the
 * sandbox spawns the binary by its canonical path, the one the fence mounts); the plug-in's own variables, laid over
 * the sandbox's environment inside the fence; and the milliseconds it may take.
 */
export interface CommandRunInput {
  readonly args: readonly string[];
  readonly own: Readonly<Record<string, string>>;
  readonly timeout: number;
}

/** What one command run left: the fence it ran through, the control it passed first, and the command's exit and output. */
export interface CommandRun extends CommandOutput {
  readonly fence: Fence;
  readonly os: string;
  readonly check: NetworkCheck | undefined;
}

/** What the outer process hands the command program, as a JSON file: the whole argv (the canonical binary first), the rest of the command, the sandbox it runs in, the zone the outer process resolved, and the caller's account where it has one. */
export interface CommandInput extends Omit<CommandRunInput, "args"> {
  readonly argv: readonly string[];
  readonly fence: Fence;
  readonly paths: SandboxPaths;
  readonly zone: string;
  readonly user?: string;
}

/** The command ran after a passing control (absent under `none`, which makes no claim); its exit code is its own, whatever it was. */
interface CommandRan extends Omit<CommandRun, "fence" | "check"> {
  readonly outcome: "ran";
  readonly check?: NetworkCheck | undefined;
}

/** What the command program writes back, as a JSON file, on every exit path of its own. */
export type CommandResult = CommandRan | InsideRefused;

/**
 * What the outer process hands the inner one, as a JSON file. The zone is the IANA one the outer process resolved,
 * handed to the harness as TZ so both print one day; the user is the caller's account as it resolved it
 * (`callerUser`), handed under the account variable, so no fence resolves its own; absent where the host has none.
 */
export interface InsideInput {
  readonly harness: string;
  readonly binary: Binary;
  readonly model: string;
  readonly provider?: string;
  readonly fence: Fence;
  readonly paths: SandboxPaths;
  readonly logDirectory: string;
  readonly run: RunInput | ProcessRunInput;
  readonly callsBefore: number;
  readonly zone: string;
  readonly user?: string;
}

/** The recorder as it ran inside: its origin, its log, and the control passed before it started; absent under `none`, which makes no claim. */
export interface InsideRecorder {
  readonly url: string;
  readonly log: string;
  readonly check?: NetworkCheck | undefined;
}

/** The plug-in's turn resolved; a process run's turns are each on record. */
interface InsideRan {
  readonly outcome: "ran";
  readonly os: string;
  readonly recorder: InsideRecorder;

  /** The turn's slot values, read where the harness ran: its environment and its view of the files. */
  readonly slots: SlotReading;

  /** A process run's turns, one record each; absent for a run of one turn. */
  readonly turns?: readonly ProcessTurn[];
}

/** The plug-in threw after the recorder started; its log is readable, the reason is here, the slots are read all the same, and a process run's turns answered before it are on record. */
interface InsideStopped {
  readonly outcome: "stopped";
  readonly os: string;
  readonly recorder: InsideRecorder;
  readonly failure: string;
  readonly slots: SlotReading;
  readonly turns?: readonly ProcessTurn[];
}

/** Nothing started: the control failed, or the harness is unknown. */
interface InsideRefused {
  readonly outcome: "refused";
  readonly os: string;
  readonly failure: string;
}

/** What the inner program writes back, as a JSON file, on every exit path of its own. */
export type InsideResult = InsideRan | InsideStopped | InsideRefused;

// One file's codec from its record's schema, as JSON text: the write encodes the record through it, the file's
// fields alone, and the read decodes the text exactly.
function fileCodec<Record, S extends Schema.Codec<Record, unknown>>(schema: S): FileCodec<Record> {
  const file = Schema.fromJsonString(schema);
  const read = Schema.decodeUnknownOption(file, EXACT);

  return {
    write: Schema.encodeSync(file),
    read: (text) => Option.getOrUndefined(read(text)),
  };
}
