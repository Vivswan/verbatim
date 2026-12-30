// The transcript mirror agy keeps beside the database, `brain/<id>/.system_generated/logs/transcript_full.jsonl`,
// read as the cross-check of a decoded conversation: every field the mirror prints that the payload also carries
// must agree, or the decoder is reading the store wrong. The mirror is never the source, so nothing under src
// reads it: it prints the user turn and the system message as the model saw them, wrapped, and names the gateway
// model where the payload keeps agy's placeholder.

import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import type {
  Conversation,
  StepPayload,
  StoredStep,
} from "../../../../src/harnesses/antigravity/harness/records.ts";
import { STEP_TYPE } from "../../../../src/harnesses/antigravity/harness/records.ts";
import { timestampToIso } from "../../../../src/harnesses/antigravity/session/util.ts";

/** The step types the transcript mirror prints. */
export type TranscriptStepType =
  "USER_INPUT" | "PLANNER_RESPONSE" | "GENERIC" | "SYSTEM_MESSAGE" | "ERROR_MESSAGE" | "CHECKPOINT";

/** A tool call as the mirror prints it, arguments already parsed. */
export interface TranscriptToolCall {
  readonly name: string;
  readonly args: unknown;
}

/** One line of `transcript_full.jsonl`; `transcript.jsonl` is the same without `response_id`. */
export interface TranscriptStep {
  readonly step_index: number;
  readonly source: string;
  readonly type: TranscriptStepType;
  readonly status: string;
  readonly created_at: string;
  readonly content?: string;
  readonly thinking?: string;
  readonly tool_calls?: readonly TranscriptToolCall[];
  readonly model?: string;
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  readonly cache_read_tokens?: number;
  readonly response_id?: string;
  readonly exit_code?: number;
  readonly error?: string;
  readonly error_code?: number;
}

const TYPE_PREFIX = "CORTEX_STEP_TYPE_";
const STATUS_PREFIX = "CORTEX_STEP_STATUS_";
const SOURCE_PREFIX = "CORTEX_STEP_SOURCE_";

/** The disagreements of one step, each named by the field it is on. */
class Findings {
  readonly lines: string[] = [];
  private readonly idx: number;
  private readonly mirror: TranscriptStep;

  constructor(idx: number, mirror: TranscriptStep) {
    this.idx = idx;
    this.mirror = mirror;
  }

  /** Record a field whose two values differ. */
  equal(field: string, ours: unknown, theirs: unknown): void {
    if (!isDeepStrictEqual(ours, theirs)) {
      this.lines.push(
        `step ${this.idx} ${field}: store ${JSON.stringify(ours)}, mirror ${JSON.stringify(theirs)}`,
      );
    }
  }

  /** Record a text the mirror's content should contain and does not. */
  contains(field: string, needle: string | undefined): void {
    if (needle !== undefined && !(this.mirror.content ?? "").includes(needle)) {
      this.lines.push(`step ${this.idx} ${field}: mirror content lacks ${JSON.stringify(needle)}`);
    }
  }
}

/** Parse a transcript file, one JSON step per line. */
export function readTranscript(path: string): TranscriptStep[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as TranscriptStep);
}

function seconds(iso: string): string {
  return `${iso.slice(0, 19)}Z`;
}

function count(value: string | undefined): number | undefined {
  return value === undefined ? undefined : Number(value);
}

function checkEnvelope(findings: Findings, stored: StoredStep, mirror: TranscriptStep): void {
  const { payload, columns } = stored;
  findings.equal("step_index", columns.idx, mirror.step_index);
  findings.equal("type", payload.type.slice(TYPE_PREFIX.length), mirror.type);
  findings.equal("status", payload.status.slice(STATUS_PREFIX.length), mirror.status);
  findings.equal("source", payload.metadata?.source?.slice(SOURCE_PREFIX.length), mirror.source);
  const created = payload.metadata?.created_at;
  if (created !== undefined) {
    findings.equal("created_at", seconds(timestampToIso(created)), mirror.created_at);
  }
}

function checkPlanner(findings: Findings, payload: StepPayload, mirror: TranscriptStep): void {
  const response = payload.planner_response ?? {};
  const usage = payload.metadata?.model_usage ?? {};
  findings.equal("content", response.response ?? "", mirror.content ?? "");
  findings.equal("thinking", response.thinking, mirror.thinking);
  findings.equal(
    "tool_calls",
    (response.tool_calls ?? []).map((call) => ({
      name: call.name,
      args:
        call.arguments_json === undefined
          ? undefined
          : (JSON.parse(call.arguments_json) as unknown),
    })),
    mirror.tool_calls ?? [],
  );
  findings.equal("input_tokens", count(usage.input_tokens), mirror.input_tokens);
  findings.equal("output_tokens", count(usage.output_tokens), mirror.output_tokens);
  findings.equal(
    "cache_read_tokens",
    count(usage.cache_read_tokens) ?? 0,
    mirror.cache_read_tokens,
  );
  findings.equal("response_id", usage.response_id, mirror.response_id);
}

function checkBody(findings: Findings, payload: StepPayload, mirror: TranscriptStep): void {
  switch (payload.type) {
    case STEP_TYPE.userInput:
      findings.contains("user_response", payload.user_input?.user_response);
      break;
    case STEP_TYPE.plannerResponse:
      checkPlanner(findings, payload, mirror);
      break;
    case STEP_TYPE.generic:
      findings.contains("result", payload.generic?.result?.result);
      findings.equal("error", payload.error?.short_error, mirror.error);
      break;
    case STEP_TYPE.systemMessage:
      findings.contains("message", payload.system_message?.message);
      break;
    case STEP_TYPE.errorMessage: {
      const error = payload.error_message?.error ?? {};
      findings.equal("error", error.short_error, mirror.error);
      findings.equal("error_code", error.error_code, mirror.error_code);
      break;
    }
    default:
      break;
  }
}

/** Every field on which the mirror and the decoded conversation disagree; empty when they agree throughout. */
export function mirrorDisagreements(
  conversation: Conversation,
  transcript: readonly TranscriptStep[],
): string[] {
  const lines: string[] = [];
  if (conversation.steps.length !== transcript.length) {
    lines.push(`step count: store ${conversation.steps.length}, mirror ${transcript.length}`);
  }
  for (const [index, stored] of conversation.steps.entries()) {
    const mirror = transcript[index];
    if (mirror === undefined) break;

    const findings = new Findings(stored.columns.idx, mirror);
    checkEnvelope(findings, stored, mirror);
    checkBody(findings, stored.payload, mirror);
    lines.push(...findings.lines);
  }

  return lines;
}
