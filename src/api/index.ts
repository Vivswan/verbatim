// The library entry, shipped as dist/index.js: the operations the CLI offers and the records they take and give.
// Each operation takes one options record and returns one result record; the two listings take none, `harnesses`
// returns the list itself, `serializeAtif` returns bytes, and `writeAtif` returns nothing. The plug-ins, the profile
// store, the sandbox, and the recorder stay behind this file; a path under those folders is reached from here only
// through an operation. The values from outside this folder are the operations' own contract: the reference grammar
// a caller spells a harness in, and the errors a caller catches by type. Every type a public record's field names is
// exported beside it, so a caller's own declarations can name what they take from one; the ATIF layer's TextPart and
// ReasoningPart carry an Atif prefix beside the request's.
export type { Blobs } from "../atif/document/blobs.ts";
export { UnwritableDocumentError } from "../atif/document/model.ts";
export {
  type Action,
  type ActionExecutor,
  type ActionPart,
  type AgentMetadata,
  type ApprovalInfo,
  AtifError,
  type AtifTrajectory,
  type BlobReference,
  type CanonicalAction,
  type CanonicalActionBase,
  type CanonicalMcpProvenance,
  type CanonicalMultiAction,
  type CanonicalSubagent,
  type CanonicalVariant,
  type CanonicalVariants,
  type Citation,
  type CompactionInfo,
  type ContentPart,
  type DataPart,
  type DocumentMeta,
  type EnvironmentDefinition,
  type ErrorInfo,
  type Extensible,
  type ExtensionPayload,
  type ExtensionRecord,
  type Extensions,
  type FieldModification,
  type FinalMetrics,
  type GranularTokenUsage,
  type McpServerDefinition,
  type MediaPart,
  type MediaPartType,
  type MediaSource,
  type ModelMetadata,
  type Modifiable,
  type ModifiedFields,
  type OutputContentPart,
  type Principal,
  type ReasoningContent,
  type ReasoningPart as AtifReasoningPart,
  type RedactionInfo,
  type RuleSlug,
  type SandboxMetadata,
  type Session,
  type SessionRecord,
  type Sha256Urn,
  type SkillDefinition,
  type Step,
  type StepMetrics,
  type StepSource,
  type SubagentDefinition,
  type TextPart as AtifTextPart,
  type Timestamp,
  type ToolDefinition,
  type Trajectory,
  type TrajectoryWithSteps,
  type TruncationInfo,
  type TruncationStrategy,
  type VcsMetadata,
} from "../atif/document/records.ts";
export {
  type Binary,
  type Compaction,
  type HarnessRef,
  parseHarnessRef,
  printHarnessRef,
  type SessionDocument,
  type Turn,
  type UnsupportedField,
  UnsupportedFieldsError,
  type UserTurn,
} from "../harnesses/contract/records.ts";
export type { Drift } from "../profile/build/check.ts";
export type { PrefetchOutcome } from "../profile/build/prefetch.ts";
export type { Remainder } from "../profile/measure/compare.ts";
export type { DiffEntry } from "../profile/measure/diff.ts";
export { TurnExitError } from "../profile/probe/runner/run.ts";
export type {
  ExactProfile,
  Exemplars,
  Fence,
  Gap,
  Gaps,
  InexactProfile,
  LiveRequests,
  Profile,
  ProfileFields,
  Prompt,
  SideCall,
  SlotName,
  Span,
  ToolResultFraming,
  Wrapping,
} from "../profile/store/records.ts";
export { MissingProfileError } from "../profile/store/store.ts";
export type {
  DialectName,
  Extras,
  FunctionTool,
  HarnessId,
  ImagePart,
  ImageSource,
  Message,
  OpaquePart,
  OpaqueTool,
  Params,
  Part,
  ReasoningParams,
  ReasoningPart,
  Request,
  ResultPart,
  Role,
  SystemBlock,
  TextPart,
  Tool,
  ToolCallPart,
  ToolResultPart,
} from "../request/records.ts";
export type { FenceChoice } from "../sandbox/fence/select/records.ts";
export type { JsonObject, JsonValue } from "../shared/json.ts";
export {
  type SerializeAtifOptions,
  serializeAtif,
  type WriteAtifOptions,
  writeAtif,
} from "./atif.ts";
export { type FromOptions, from } from "./from.ts";
export {
  type BinaryState,
  type HarnessStatus,
  harnesses,
  type Inventory,
  inventory,
  MismatchedHarnessError,
  type Notice,
  type ResolvedHarness,
  type ResolveHarnessOptions,
  resolveHarness,
} from "./harnesses.ts";
export {
  type PrefetchOptions,
  type ProfileCheckOptions,
  type ProfileCheckResult,
  type ProfileShowOptions,
  prefetch,
  profileCheck,
  profileShow,
} from "./profile.ts";
export {
  type CalendarDay,
  CalendarDayError,
  calendarDay,
  InexactProfileError,
  MissingModelError,
  type RenderRequestOptions,
  type RequestCheckOptions,
  type RequestCheckResult,
  type RequestOptions,
  type RequestResult,
  renderRequest,
  request,
  requestCheck,
} from "./request.ts";
export {
  type ToOptions,
  type ToResult,
  to,
  type Workspace,
  type WorkspaceSource,
  WriteAfterDropError,
} from "./to.ts";
