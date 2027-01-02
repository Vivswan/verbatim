// The document as the walk admitted it, the one shape the rows and the derivation build from.
//
// Beside each step ride what the walk settled of it: the row it becomes (a user, an assistant, or a compaction
// row), a response's model as its row spells it, its error and its finish in the store's words, its parts placed
// with each marker's call and that call's outcome and status, a person's attachments with their bytes, and a
// compaction's outcome. The rows and the derivation take these typed and check none again. What the walk
// verified rides beside the ATIF, never in it, so the step stays the document's own.

import type {
  Action,
  ActionPart,
  DataPart,
  MediaPart,
  Step,
  TextPart,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import type { JsonObject } from "../../../shared/json.ts";
import type {
  CompactionOutcome,
  KeptFile,
  MessageModel,
  TextPartData,
  ToolError,
  UNFINISHED_STATES,
} from "../harness/records.ts";

/**
 * A call's outcome in the store's words, each with the status its row writes: failed by an error the store holds
 * (status error), completed by its texts (status completed), or unanswered in the unfinished state the store read
 * it in (streaming, running).
 */
export type CallOutcome =
  | {
      readonly kind: "failed";
      readonly status: "error";
      readonly error: ToolError;
      readonly output?: readonly TextPartData[];
    }
  | {
      readonly kind: "completed";
      readonly status: "completed";
      readonly output: readonly TextPartData[];
    }
  | { readonly kind: "unanswered"; readonly status: (typeof UNFINISHED_STATES)[number] };

/** A call as the walk admitted it: the action, and its outcome with the status its row writes. */
export interface AdmittedCall {
  readonly action: Action;
  readonly outcome: CallOutcome;
}

/** Where a part of a response stands: its slot in the rows' order (markedContent), and its holder's record (partIdentityOf), empty for one from elsewhere. */
interface Placed {
  readonly slot: number;
  readonly identity: JsonObject;
}

/** A text of a response as the walk admitted it. */
interface AdmittedText extends Placed {
  readonly kind: "text";
  readonly part: TextPart;
}

/** A reasoning row of a response as the walk admitted it: the data part, its text, and its native replay data where the row keeps some. */
export interface AdmittedReasoning extends Placed {
  readonly kind: "reasoning";
  readonly part: DataPart;
  readonly text: string;
  readonly native: JsonObject | undefined;
}

/** A marker of a response as the walk admitted it, with the call it names; `identity` is the call's record. */
export interface AdmittedMarker extends Placed {
  readonly kind: "call";
  readonly part: ActionPart;
  readonly call: AdmittedCall;
}

/** One part of a response as the walk admitted it, in the rows' order: a text, a reasoning row, or a marker with its call. */
export type AdmittedPart = AdmittedText | AdmittedReasoning | AdmittedMarker;

/** An attachment of a person's step as the walk admitted it: the part, its slot, the record it takes (attachmentPlacements), and its bytes from the document's blobs. */
export interface AdmittedAttachment {
  readonly part: MediaPart;
  readonly slot: number;
  readonly kept: KeptFile | undefined;
  readonly bytes: Uint8Array;
}

/** A person's step as the walk admitted it: the step, the record it retained from the read (empty for one from elsewhere), and its attachments with their bytes. */
export interface AdmittedUserStep {
  readonly kind: "user";
  readonly step: Step;
  readonly record: JsonObject;
  readonly attachments: readonly AdmittedAttachment[];
}

/**
 * A response as the walk admitted it: its record, the model its row spells, its error in the store's words, and
 * its parts placed. `spelledFinish` is the finish the table spells for its stop reason, the spelling a rendered
 * row takes; a row whose recorded finish still reads as the reason keeps its own (write.ts).
 */
export interface AdmittedAgentStep {
  readonly kind: "agent";
  readonly step: Step;
  readonly record: JsonObject;
  readonly model: MessageModel;
  /** The field the model's spelling came from (records.ts responseModel), the one a refusal of it names. */
  readonly modelPath: string;
  readonly error: ToolError | undefined;
  readonly spelledFinish: string | undefined;
  readonly parts: readonly AdmittedPart[];
}

/** What a compaction row holds, by the state the walk admitted: the summary so far (running), the summary (completed), or the error in the store's words (failed). */
export type CompactionState =
  | { readonly outcome: Exclude<CompactionOutcome, "failed">; readonly summary: string }
  | { readonly outcome: "failed"; readonly error: ToolError };

/** A compaction step as the walk admitted it: its record and its state. */
export type AdmittedCompactionStep = {
  readonly kind: "compaction";
  readonly step: Step;
  readonly record: JsonObject;
} & CompactionState;

/** A step as the walk admitted it, by the row it becomes. */
export type AdmittedStep = AdmittedUserStep | AdmittedAgentStep | AdmittedCompactionStep;

/** A session as the walk admitted it: the trajectory as given with its index in the document, the model its row spells (none where the agent names none), and its steps admitted. */
export interface AdmittedSession {
  readonly entry: TrajectoryWithSteps;
  readonly index: number;
  readonly model: MessageModel | undefined;
  readonly steps: readonly AdmittedStep[];
}

/** The document as the walk admitted it: every session the reader walks, in document order, and the root among them. */
export interface AdmittedDocument {
  readonly root: AdmittedSession;
  readonly sessions: readonly AdmittedSession[];
}
