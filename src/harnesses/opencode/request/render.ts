// A step as the harness itself builds it for the model (runner/to-llm-message.ts), in @opencode/ai 2.7.0's own
// message vocabulary, which that package's request compiler then spells for the dialect (wire.ts reaches it
// through `ai.generate` under a capturing transport; measured byte-equal to every fenced live request of the three
// families at 2.6.7 and to the probe's at 2.7.0). What a response replays of its parts follows the same source: a
// cut response withholds the native data of its last part where that part is a text and drops the calls it never
// ran, and native data follows the model that produced it. Each message is counted as the harness estimates it
// (compaction.ts estimatePart): every text on its own, a reasoning row's text, an image and a pdf at their flat
// rates, a file inside a tool result by its mime. The media pass (prepared) runs as the harness's does, over every
// message and in its order: a person's and a response's media, and the files inside a response's or a tool
// message's content result, each the model takes or the harness's text in its place, then the budgets.
//
// @opencode/core 2.7.0 exports these rules themselves (session/runner/to-llm-message.ts toLLMMessages and
// userContent, session/model-request.ts unsupportedParts, boundMedia and outputLimit, session/compaction.ts
// estimatePart); bundled alone for node at 2.7.0, runner/to-llm-message.ts weighs 7.8 MB and fails to import under
// node 24 (the bundle carries jsonc-parser's UMD build, whose `require("./impl/format")` node cannot resolve), and
// session/compaction.ts and model-request.ts fail the same way, so those rules are ported here from the tagged
// source and the package serves as the oracle in the tests, which run under bun. Its mime, pdf, token, recent-text,
// session schema and subagent-completion modules import under node on their own, so the code calls them.

import { win32 } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Media,
  type MediaPart as MediaPartInput,
  Message,
  ReasoningEfforts,
  type ReasoningPart,
  type TextPart,
  type ToolCallPart,
  type ToolResultPart,
} from "@opencode/ai";
import { Mime } from "@opencode/core/mime";
import { Pdf } from "@opencode/core/pdf";
import { estimate as estimateTokens } from "@opencode/core/util/token";
import type { ContentPart, Step } from "../../../atif/document/records.ts";
import type { Origin } from "../../../request/records.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import { ABORTED_TYPE, interruptedError } from "../harness/records.ts";
import type {
  AdmittedAgentStep,
  AdmittedCall,
  AdmittedMarker,
  AdmittedPart,
  AdmittedReasoning,
  AdmittedText,
  AdmittedUserStep,
  CallOutcome,
} from "../session/admitted.ts";
import { callExecuted, partAsRead, callInput as rowInput } from "../session/write.ts";

// The harness counts a text by the core package's own estimate (util/token.ts), an image and a pdf at a flat rate,
// and audio and video by their base64 size (compaction.ts estimateMedia).
export { estimateTokens };

const IMAGE_TOKENS = 1_500;
const PDF_TOKENS = 2_000;
const VIDEO_BASE64_PER_TOKEN = 500;
const AUDIO_BASE64_PER_TOKEN = 650;

// The variants 2.7.0 replays as an effort note of their own name (runner/to-llm-message.ts EFFORT_VARIANTS).
const EFFORT_VARIANTS: ReadonlySet<string> = new Set(ReasoningEfforts);

const PDF_MIME = "application/pdf";
const TEXT_MIME = "text/plain";
const DIRECTORY_MIME = "application/x-directory";

// The images the harness sends as media (to-llm-message.ts imageMimes); with a pdf and the audio and video
// containers mime.ts lists, any other mime is a file its tools can open, which goes without a stored path.
const IMAGE_MIMES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

// The media the harness keeps within a request (session/model-request.ts boundMedia): the images' base64 bytes up
// to a trigger, cut back to a target from the oldest; audio and video within a budget and a count of their own.
const IMAGE_BYTES_TRIGGER = 25 * 1024 * 1024;
const IMAGE_BYTES_TARGET = 15 * 1024 * 1024;
const AUDIO_VIDEO_TRIGGER = { bytes: 60 * 1024 * 1024, count: 4 };
const AUDIO_VIDEO_TARGET = { bytes: 30 * 1024 * 1024, count: 2 };
// A file's data URI, whose base64 the media pass reads (session/model-request.ts replaceMedia).
const DATA_URI = /^data:[^,]*;base64,/i;
const IMAGE_REMOVED =
  "[This image was removed to reduce the request size and is no longer visible. Do not make claims about its contents from memory. If needed, retrieve it again with an available tool or ask the user to attach it again.]";

// The marker a provider-run call's record carries when its text result encodes JSON the provider's own item
// (to-llm-message.ts HOSTED_JSON_RESULT_KEY).
const HOSTED_JSON_RESULT_KEY = "$opencodeJsonResult";

// A cut response keeps a call whose error names its input, and loses nothing after an abort (runner/to-llm-message.ts).
const INPUT_ERROR_PREFIX = "tool.input";

/** A canonical message, as `Message.make` builds one. */
export type Canonical = ReturnType<typeof Message.make>;

type CanonicalPart = Canonical["content"][number];

type Native = NonNullable<TextPart["native"]>;
type UserPart = TextPart | MediaPartInput;
type AssistantPart = TextPart | ReasoningPart | ToolCallPart | ToolResultPart;

/** How a built message's rendered messages are named: by one fixed origin, or by the step's calls rule (callsOrigin) over the calls and texts each rendered message holds. */
export type Naming = { readonly fixed: Origin } | { readonly calls: number };

/** One canonical message with the harness's count of it and how its rendered messages are named. */
export interface Built {
  readonly message: Canonical;
  readonly estimate: number;
  readonly naming: Naming;
}

/** What a response's row names where the step names none: the agent the probe ran as; `pinned` is the provider entry the request's model runs under. */
export interface RowDefaults {
  readonly agent: string | undefined;
  readonly pinned: string;
}

/** A person's attachment as the store holds it beside its bytes (2.7.0 prompt.ts FileAttachment): the record the reader kept, else the part alone. */
interface StoredFile {
  readonly data: string;
  readonly mime: string;
  readonly name: string | undefined;
  readonly description: string | undefined;
  readonly mention: string | undefined;
  readonly source: JsonObject;
}

function estimateMedia(mime: string, base64Length: number): number {
  const type = mime.toLowerCase();
  if (type.startsWith("image/")) return IMAGE_TOKENS;
  if (type === PDF_MIME) return PDF_TOKENS;
  if (type.startsWith("video/")) {
    return Math.max(IMAGE_TOKENS, Math.ceil(base64Length / VIDEO_BASE64_PER_TOKEN));
  }
  if (type.startsWith("audio/")) return Math.ceil(base64Length / AUDIO_BASE64_PER_TOKEN);

  return 0;
}

// The bytes a media part counts for, in its estimate and in the bound (session/model-request.ts mediaBytes): its
// base64 length, a bytes source as the length its base64 would have, a remote one nothing.
function mediaBytes(media: MediaPartInput["media"]): number {
  const { source } = media;
  if (source.type === "base64") return source.data.length;
  if (source.type === "bytes") return Math.ceil(source.data.byteLength / 3) * 4;

  return 0;
}

// A result as the harness counts it (compaction.ts estimatePart).
function estimateResult(result: ToolResultPart["result"]): number {
  if (result.type === "content") {
    return result.value.reduce(
      (sum, item) =>
        sum +
        (item.type === "text"
          ? estimateTokens(item.text)
          : estimateMedia(item.mime, item.uri.length)),
      0,
    );
  }

  return estimateTokens(
    typeof result.value === "string" ? result.value : (JSON.stringify(result.value) ?? ""),
  );
}

// A part as the harness counts it (compaction.ts estimatePart): a provider compaction's own part by its text, an
// effort note and a tool change as nothing.
function estimatePart(part: CanonicalPart): number {
  switch (part.type) {
    case "text":
    case "reasoning":
      return estimateTokens(part.text);
    case "media":
      return estimateMedia(part.media.source.mediaType ?? "", mediaBytes(part.media));
    case "tool-call":
      return estimateTokens(`${part.name}${JSON.stringify(part.input) ?? ""}`);
    case "tool-result":
      return estimateResult(part.result);
    case "compaction":
      return estimateTokens(part.text ?? "");
    default:
      return 0;
  }
}

function estimateContent(parts: readonly CanonicalPart[]): number {
  return parts.reduce((sum, part) => sum + estimatePart(part), 0);
}

function text(value: string): TextPart {
  return { type: "text", text: value };
}

// The modality a mime names (session/model-request.ts mimeToModality).
function modalityOf(mime: string): string | undefined {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";

  return mime === PDF_MIME ? "pdf" : undefined;
}

/** A media as the harness's media pass sees one (session/model-request.ts replaceMedia): its mime, its name, its inline bytes where it has them, and a read of the bytes. */
interface SeenMedia {
  readonly mime: string;
  readonly name: string | undefined;
  readonly inline: Inline | undefined;
  readonly data: () => Uint8Array | undefined;
}

/** What the pass makes of a media: the harness's text in its place, the mime it sniffed, or nothing. */
type MediaUpdate = string | { readonly mime: string } | undefined;

/** What a request's media are judged by: the input modalities the model's entry takes, and the language API its entrypoint speaks (`model.api.name`). */
export interface Takes {
  readonly input: readonly string[];
  readonly api: string;
}

// The APIs that carry an audio or a video at all (session/model-request.ts AUDIO_APIS, VIDEO_APIS); whether the
// model takes one is its input modalities. Another API refuses the media even for a model that lists the modality.
const MEDIA_APIS: Readonly<Record<string, ReadonlySet<string>>> = {
  audio: new Set(["generate-content", "interactions", "responses"]),
  video: new Set(["generate-content", "interactions"]),
};

// Why a media of `modality` is not taken, in the harness's two words (model-request.ts): the model's modalities
// lack it, else the API the model is served through carries none of it; nothing where it is taken.
function untaken(takes: Takes, modality: string): string | undefined {
  if (!takes.input.some((item) => item.startsWith(modality))) {
    return `this model does not support ${modality} input`;
  }
  const apis = MEDIA_APIS[modality];

  return apis === undefined || apis.has(takes.api)
    ? undefined
    : `the ${takes.api} API does not support ${modality} input`;
}

/**
 * Whether the model takes a media, as the harness checks it (session/model-request.ts unsupportedMedia, the checks
 * the core package's own mime and pdf modules): an image's bytes are validated as base64 and sniffed, a sniffed
 * type standing in for the declared one and a type that is no image refused; a modality the model's input lacks
 * is refused; a pdf that needs a password is refused; each refusal is the harness's own error text, named by the
 * file where it has a name, else by the modality. A media is taken when one of the entry's modalities opens with
 * its own, and an audio or a video only on an API that carries it (MEDIA_APIS), whatever the entry lists.
 */
function unsupportedMedia(media: SeenMedia, takes: Takes): MediaUpdate {
  const declared = Mime.essence(media.mime);
  const modality = modalityOf(declared);
  if (modality === undefined) return undefined;

  const label = media.name ? `"${media.name}"` : modality;
  const image = modality === "image" && media.inline !== undefined ? imageBytes(media.inline) : {};
  if ("error" in image) return `ERROR: Cannot read ${label} (${image.error}). Inform the user.`;

  const why = untaken(takes, modality);
  if (why !== undefined) return `ERROR: Cannot read ${label} (${why}). Inform the user.`;
  const bytes = modality === "pdf" ? media.data() : undefined;
  if (bytes !== undefined && Pdf.needsPassword(bytes)) {
    return `ERROR: Cannot read ${media.name ? `"${media.name}"` : "pdf"} (the PDF is password protected). Inform the user and ask for a copy without a password.`;
  }

  return image.mime === undefined || image.mime === declared ? undefined : { mime: image.mime };
}

/** A media part's inline bytes as the harness reads them (model-request.ts replaceMedia): base64 text or bytes; a remote source has none. */
type Inline =
  | { readonly kind: "base64"; readonly data: string }
  | { readonly kind: "bytes"; readonly data: Uint8Array };

function inlineOf(source: MediaPartInput["media"]["source"]): Inline | undefined {
  if (source.type === "base64") return { kind: "base64", data: source.data };
  if (source.type === "bytes") return { kind: "bytes", data: source.data };

  return undefined;
}

function bytesOf(inline: Inline): Uint8Array {
  return inline.kind === "bytes" ? inline.data : Buffer.from(inline.data, "base64");
}

// An image's bytes checked as the harness checks them (mime.ts): base64 that decodes, or bytes that are not empty,
// and a signature that is an image's where one is sniffed, which then names the type.
function imageBytes(inline: Inline): { readonly error: string } | { readonly mime?: string } {
  const valid =
    inline.kind === "base64" ? Mime.isValidBase64(inline.data) : inline.data.byteLength > 0;
  if (!valid) return { error: "the image data is empty or not valid base64" };
  const detected =
    inline.kind === "base64"
      ? Mime.detectMediaFromBase64(inline.data)
      : Mime.detectMedia(inline.data.subarray(0, 64));
  if (detected !== undefined && !detected.startsWith("image/")) {
    return { error: `unsupported image format: ${detected}` };
  }

  return detected === undefined ? {} : { mime: detected };
}

function isMediaAttachment(file: StoredFile): boolean {
  return IMAGE_MIMES.has(file.mime) || file.mime === PDF_MIME || Mime.audioVideo.has(file.mime);
}

function media(file: StoredFile): MediaPartInput {
  return {
    type: "media",
    media: Media.base64(file.data, file.mime),
    ...(file.name === undefined ? {} : { filename: file.name }),
  };
}

// The path a `file:` URI source names (to-llm-message.ts attachmentLocation); nothing for a URI node cannot turn
// into a local path (a host, a bad escape).
function attachmentLocation(file: StoredFile): string | undefined {
  const uri =
    file.source.type === "uri" && typeof file.source.uri === "string" ? file.source.uri : "";
  const url = URL.parse(uri);
  if (url?.protocol !== "file:") return undefined;
  try {
    return fileURLToPath(url);
  } catch {
    return undefined;
  }
}

function sourceName(file: StoredFile, fallback: string): string {
  if (file.name !== undefined) return file.name;
  if (file.source.type === "uri" && typeof file.source.uri === "string") return file.source.uri;

  return fallback;
}

function lines(entries: readonly (string | undefined)[]): string {
  return entries.filter((line): line is string => line !== undefined).join("\n");
}

// A text or directory attachment as the harness inlines it (to-llm-message.ts textAttachment, directoryAttachment).
function textAttachment(file: StoredFile): TextPart {
  const body = Buffer.from(file.data, "base64").toString("utf8");
  if (file.mime === DIRECTORY_MIME) {
    const empty = file.data.length === 0;

    return text(
      `\n\n${lines([
        `Attached directory: ${attachmentLocation(file) ?? sourceName(file, "directory")}`,
        file.description === undefined ? undefined : `Description: ${file.description}`,
        empty ? undefined : "",
        empty ? undefined : body,
      ])}`,
    );
  }

  return text(
    `\n\n${lines([
      `Attached file: ${sourceName(file, "inline attachment")}`,
      file.description === undefined ? undefined : `Description: ${file.description}`,
      "",
      body,
    ])}`,
  );
}

// The label a mentioned inline attachment goes under (to-llm-message.ts mediaLabel).
function mediaLabel(file: StoredFile, labelAllInline: boolean): string | undefined {
  if (file.source.type !== "inline") return undefined;
  const mention = file.mention;
  const mentionName = mention?.startsWith("@") ? mention.slice(1) : undefined;
  if (mentionName) {
    if (file.name && file.name !== mentionName && win32.basename(file.name) !== mentionName) {
      return `Attached file (${mention}): ${file.name}`;
    }

    return `Attached file: ${file.name ?? mentionName}`;
  }
  if (labelAllInline) {
    if (mention)
      return file.name ? `Attached file (${mention}): ${file.name}` : `Attached file: ${mention}`;
    if (file.name) return `Attached file: ${file.name}`;
  }

  return undefined;
}

// One attachment's parts (to-llm-message.ts attachmentContent): a text or directory inlined, a media after the
// path its `file:` URI names or the label its mention gives it, any other kind nothing, since the harness names
// such a file by a stored path the derive has none of.
function attachmentContent(file: StoredFile, labelAllInline: boolean): UserPart[] {
  if (file.mime === TEXT_MIME || file.mime === DIRECTORY_MIME) return [textAttachment(file)];
  if (!isMediaAttachment(file)) return [];

  const location = attachmentLocation(file);
  if (location !== undefined) return [text(`Attached file: ${location}`), media(file)];

  const label = mediaLabel(file, labelAllInline);

  return [...(label === undefined ? [] : [text(label)]), media(file)];
}

// The attachments' parts (to-llm-message.ts userAttachmentContent): every one labeled once two or more inline media
// with a mention are present, a repeat of one (its mime, name, description, mention and bytes) sent once.
function attachmentsContent(files: readonly StoredFile[]): UserPart[] {
  const mentioned = (file: StoredFile) =>
    isMediaAttachment(file) && file.source.type === "inline" && Boolean(file.mention);
  const labelAllInline = files.some((file) => mentioned(file) && file.mention?.startsWith("@"));
  if (files.filter(mentioned).length < 2) {
    return files.flatMap((file) => attachmentContent(file, labelAllInline));
  }

  const seen = new Map<string, Set<string>>();

  return files.flatMap((file) => {
    if (!mentioned(file)) return attachmentContent(file, labelAllInline);
    const metadata = JSON.stringify([
      file.mime,
      file.name ?? null,
      file.description ?? null,
      file.mention,
    ]);
    const payloads = seen.get(metadata) ?? new Set<string>();
    if (payloads.has(file.data)) return [];
    payloads.add(file.data);
    seen.set(metadata, payloads);

    return attachmentContent(file, labelAllInline);
  });
}

// The step's attachments as the store holds them: each part over the record it takes (the walk's placements, the
// writer's own resolution), its bytes as the walk admitted them, a part without a record as an inline file.
function storedFiles(step: AdmittedUserStep): StoredFile[] {
  return step.attachments.map(({ part, kept, bytes }) => {
    const entry = kept?.record ?? {};
    const mention = isJsonObject(entry.mention) ? entry.mention.text : undefined;

    return {
      data: Buffer.from(bytes).toString("base64"),
      mime: part.source.media_type,
      name: part.source.filename,
      description: typeof entry.description === "string" ? entry.description : undefined,
      mention: typeof mention === "string" ? mention : undefined,
      source: isJsonObject(entry.source) ? entry.source : { type: "inline" },
    };
  });
}

// The texts of the skills a person's row activated (to-llm-message.ts userContent); the row keeps them under
// `skills`, each with a `text` where it has one.
function skillTexts(step: AdmittedUserStep): string[] {
  const skills = Array.isArray(step.record.skills) ? step.record.skills : [];

  return skills.flatMap((skill) =>
    isJsonObject(skill) && typeof skill.text === "string" ? [skill.text] : [],
  );
}

function userTexts(step: Step): string[] {
  return (step.content ?? []).flatMap((part) =>
    part.type === "text" && part.text !== "" ? [part.text] : [],
  );
}

/**
 * A person's turn as the harness builds it (runner/to-llm-message.ts userContent): the activated skills' texts,
 * its own text unless empty, then its attachments; nothing where all that is empty, as the harness sends no message
 * for it. Whether the model takes each media is `prepared`'s question, asked of every message alike.
 */
export function userBuilt(step: AdmittedUserStep, stepId: number): Built | undefined {
  const content: UserPart[] = [
    ...skillTexts(step).map(text),
    ...userTexts(step.step).map(text),
    ...attachmentsContent(storedFiles(step)),
  ];
  if (content.length === 0) return undefined;

  return {
    message: Message.make({ role: "user", content }),
    estimate: estimateContent(content),
    naming: { fixed: { from: "step", step: stepId } },
  };
}

/** A message as the harness kept it, counted as it counts it, under a fixed origin: a provider compaction's window message. */
export function canonicalBuilt(message: Canonical, origin: Origin): Built {
  return { message, estimate: estimateContent(message.content), naming: { fixed: origin } };
}

/** A message of one text under a fixed origin: the turn, a compaction prompt, a checkpoint. */
export function textBuilt(value: string, origin: Origin): Built {
  return {
    message: Message.make({ role: "user", content: [text(value)] }),
    estimate: estimateTokens(value),
    naming: { fixed: origin },
  };
}

// The effort a variant asks in a note (runner/to-llm-message.ts variantEffort): the model's default for none or
// `default`, reasoning off for `persistent`, a reasoning effort as itself; any other word makes no note.
function variantEffort(variant: unknown): { readonly effort: string | undefined } | undefined {
  if (variant === undefined || variant === "default") return { effort: undefined };
  if (variant === "persistent") return { effort: "disabled" };
  if (typeof variant === "string" && EFFORT_VARIANTS.has(variant)) return { effort: variant };

  return undefined;
}

/**
 * A model-switched row as the harness replays it (runner/to-llm-message.ts modelSwitched): one system message of
 * an effort part where the row's model and its previous both name the request's model (`model` under the entry
 * `pinned`) and both variants ask an effort; nothing for a switch of provider or model, a previous absent, or a
 * variant the harness has no effort for, and nothing for any other row.
 */
export function switchedBuilt(
  row: JsonObject,
  model: string,
  pinned: string,
  origin: Origin,
): Built | undefined {
  const { model: to, previous: from } = row;
  if (row.type !== "model-switched" || !isJsonObject(to) || !isJsonObject(from)) return undefined;
  const same = (ref: JsonObject): boolean => ref.providerID === pinned && ref.id === model;
  if (!same(to) || !same(from)) return undefined;

  const effort = variantEffort(to.variant);
  const previous = variantEffort(from.variant);
  if (effort === undefined || previous === undefined) return undefined;

  return canonicalBuilt(
    Message.effort({ effort: effort.effort, previous: previous.effort }),
    origin,
  );
}

// A call the harness counts as run (runner/to-llm-message.ts ranTool): one with a start, or completed.
function ranCall(call: AdmittedCall): boolean {
  return call.action.start_time !== undefined || call.outcome.kind === "completed";
}

// A call the harness replays on a response it cut (runner/to-llm-message.ts assistant): one that ran, or one
// whose error is the call's own input, which the model may reissue.
function replayedOnCut(call: AdmittedCall): boolean {
  if (ranCall(call)) return true;

  const { outcome } = call;

  return outcome.kind === "failed" && outcome.error.type.startsWith(INPUT_ERROR_PREFIX);
}

/**
 * The parts a response replays (runner/to-llm-message.ts assistant). One that ended early (`cut`): a call it
 * holds that never ran goes, unless its error is the call's input; after an error that is no abort, everything
 * past the last local call that ran goes too. A response settled on resume carries the settlement's abort whatever
 * error it held, so nothing past a call goes.
 */
function replayedParts(
  step: AdmittedAgentStep,
  replay: Replay,
  executed: ReadonlyMap<string, boolean | undefined>,
): readonly AdmittedPart[] {
  const { parts } = step;
  if (!replay.cut) return parts;

  let kept = parts;
  if (!replay.settled && step.error !== undefined && step.error.type !== ABORTED_TYPE) {
    const last = parts.findLastIndex(
      (part) =>
        part.kind === "call" &&
        executed.get(part.call.action.action_id) !== true &&
        ranCall(part.call),
    );
    kept = parts.slice(0, last + 1);
  }

  return kept.filter((part) => part.kind !== "call" || replayedOnCut(part.call));
}

/**
 * What a response replays of its parts' native data (to-llm-message.ts assistant): `model` says the producing
 * model is the request's, so item ids, encrypted reasoning and signatures follow (canReplay, the credential taken
 * as the run's own); `provider` says the producing provider entry is, so a provider-run call's result data follows;
 * `settled` says the response is settled on resume, under the harness's own abort; `cut` says it ended early (an
 * error, no finish word, or settled), and `tail` is its last part, whose native data a cut response withholds where
 * it is a text.
 */
export interface Replay {
  readonly model: boolean;
  readonly provider: boolean;
  readonly cut: boolean;
  readonly settled: boolean;
  readonly tail: ContentPart | undefined;
}

/**
 * What a response replays of its native data and how (`Replay`): `settled` says the caller found the response
 * settled on resume (the derive's settledAt: no completion time, at or after the latest completed compaction), its
 * unanswered calls answering as the harness's abort.
 */
export function replayOf(
  step: AdmittedAgentStep,
  model: string,
  defaults: RowDefaults,
  settled: boolean,
): Replay {
  const provider = step.model.providerID === defaults.pinned;
  // A settled response carries the abort the settlement gave it, so it is cut too.
  const cut = settled || step.error !== undefined || step.spelledFinish === undefined;

  return {
    model: provider && step.model.id === model,
    provider,
    cut,
    settled,
    tail: cut ? step.parts.at(-1)?.part : undefined,
  };
}

// The native replay data a record keeps, under the protocol's key (to-llm-message.ts nativeMetadata), an empty
// object kept as the harness keeps it; a call's or result's loses the hosted-result marker alone
// (stripHostedJsonMarker), which leaves nothing where the marker was all of it. Nothing where the record keeps none.
function nativeOf(native: unknown, key: string, tool = false): { readonly native?: Native } {
  if (!isJsonObject(native)) return {};
  if (!tool) return { native: { [key]: native } };
  const { [HOSTED_JSON_RESULT_KEY]: marker, ...rest } = native;

  return marker !== undefined && Object.keys(rest).length === 0 ? {} : { native: { [key]: rest } };
}

// A text as the response keeps it (to-llm-message.ts): an empty one goes, and on a cut response a blank one too
// (meaningful); its native data follows from the producing model while the text is as read and not the tail.
function textPart(part: AdmittedText, replay: Replay, key: string): TextPart | undefined {
  const { text: value } = part.part;
  if (replay.cut ? value.trim() === "" : value === "") return undefined;

  const native =
    replay.model && part.part !== replay.tail && partAsRead(part)
      ? nativeOf(part.identity.native, key)
      : {};

  return { type: "text", text: value, ...native };
}

// A reasoning row as the harness keeps it (to-llm-message.ts): nothing when a cut response has no call or
// non-blank text after it; from the producing model its text with its native data, for the protocol to replay;
// from another model its text alone, where it has one; nothing with neither. The row's data is what the writer
// writes, so the same data renders the same whichever record the part came with.
function reasoningPart(
  part: AdmittedReasoning,
  after: readonly AdmittedPart[],
  replay: Replay,
  key: string,
): ReasoningPart | undefined {
  const ends =
    replay.cut &&
    !after.some(
      (next) => next.kind === "call" || (next.kind === "text" && next.part.text.trim() !== ""),
    );
  if (ends) return undefined;

  const value = part.text;
  if (replay.model) {
    const native = nativeOf(part.native, key);

    return value === "" && native.native === undefined
      ? undefined
      : { type: "reasoning", text: value, ...native };
  }

  return value === "" ? undefined : { type: "reasoning", text: value };
}

// An unanswered call's result in a settled response (runner/llm.ts settleStaleToolCalls): the abort naming the
// tool, no content, over a running call's metadata as read (an edited call's is written empty). Measured at 2.7.0.
function interruptedResult(marker: AdmittedMarker, asRead: boolean): ToolResultPart["result"] {
  const { action, outcome } = marker.call;
  const state = isJsonObject(marker.identity.state) ? marker.identity.state : {};
  const running = outcome.kind === "unanswered" && outcome.status === "running";

  return {
    type: "error",
    value: {
      error: interruptedError(action.name, asRead && running ? state.metadata : undefined),
      content: [],
    },
  };
}

// A failed call's result: its stored error whole while the call is as read, else the error in the store's form
// as the walk admitted it, with the texts it produced.
function failedResult(
  outcome: Extract<CallOutcome, { kind: "failed" }>,
  marker: AdmittedMarker,
  asRead: boolean,
): ToolResultPart["result"] {
  const content = (outcome.output ?? []).map((part) => ({
    type: "text" as const,
    text: part.text,
  }));
  const { state } = marker.identity;
  const stored =
    asRead && isJsonObject(state) && isJsonObject(state.error) ? state.error : undefined;

  return { type: "error", value: { error: stored ?? outcome.error, content } };
}

// A call's result as the harness carries it (to-llm-message.ts toolResult, completedResult): one text as text, or
// as the JSON it encodes where the provider ran the call and marked the result so, several texts as content
// items, a failure as its stored error (failedResult); nothing for a call without a result, unless its response is
// settled on resume (interruptedResult).
function toolResult(
  marker: AdmittedMarker,
  jsonResult: boolean,
  asRead: boolean,
  settled: boolean,
): ToolResultPart["result"] | undefined {
  const { outcome } = marker.call;
  if (outcome.kind === "unanswered") return settled ? interruptedResult(marker, asRead) : undefined;
  if (outcome.kind === "failed") return failedResult(outcome, marker, asRead);

  const [only, ...more] = outcome.output;
  if (only !== undefined && more.length === 0) {
    if (jsonResult) {
      try {
        return { type: "json", value: JSON.parse(only.text) };
      } catch {
        return { type: "text", value: only.text };
      }
    }

    return { type: "text", value: only.text };
  }

  return {
    type: "content",
    value: outcome.output.map((part) => ({ type: "text" as const, text: part.text })),
  };
}

function hostedJson(marker: AdmittedMarker, executed: boolean): boolean {
  const { native } = marker.identity;

  return executed && isJsonObject(native) && native[HOSTED_JSON_RESULT_KEY] === true;
}

// A call's input as the harness sends it (to-llm-message.ts toolInput): the input its row writes, and where the
// row's state is streaming, the text received so far decoded as JSON, or kept as the text where it is none.
function callInput(marker: AdmittedMarker): unknown {
  const { status, input } = rowInput(marker);
  if (status !== "streaming" || typeof input !== "string") return input;
  try {
    return JSON.parse(input) as unknown;
  } catch {
    return input;
  }
}

// A call's input in a settled response: a streaming call's becomes the empty object the settlement writes
// (message-updater.ts tool.failed); any other call's is the row's (callInput).
function settledInput(marker: AdmittedMarker, replay: Replay): unknown {
  const { outcome } = marker.call;
  if (replay.settled && outcome.kind === "unanswered" && outcome.status === "streaming") return {};

  return callInput(marker);
}

// The executed flag of a call in a settled response: an unanswered call's becomes false where it was none, as the
// settlement writes it; any other call's stays as read.
function settledFlag(
  marker: AdmittedMarker,
  flag: boolean | undefined,
  replay: Replay,
): boolean | undefined {
  if (!replay.settled || marker.call.outcome.kind !== "unanswered") return flag;

  return flag === true;
}

// A call and, where the provider ran it, its result, as the response's own content (to-llm-message.ts): the row's
// executed flag on each as the row carries it, the call's native data from the producing model, a provider-run
// result's from the producing provider.
function callParts(
  marker: AdmittedMarker,
  replay: Replay,
  key: string,
  executed: boolean | undefined,
): AssistantPart[] {
  const { action } = marker.call;
  const asRead = partAsRead(marker);
  const native = (allowed: boolean) =>
    allowed && asRead ? nativeOf(marker.identity.native, key, true) : {};
  const flag = executed === undefined ? {} : { providerExecuted: executed };
  const callPart: ToolCallPart = {
    type: "tool-call",
    id: action.action_id,
    name: action.name,
    input: settledInput(marker, replay),
    ...flag,
    ...native(replay.model),
  };
  if (executed !== true) return [callPart];

  const result = toolResult(marker, hostedJson(marker, true), asRead, replay.settled);
  if (result === undefined) return [callPart];

  return [
    callPart,
    {
      type: "tool-result",
      id: action.action_id,
      name: action.name,
      result,
      ...flag,
      ...native(replay.provider),
    },
  ];
}

/** A response as the harness builds it: its own message, where it keeps a meaningful part, and one tool message per result of a call it ran locally. */
export interface AgentBuilt {
  readonly assistant: Built | undefined;
  readonly results: readonly Built[];
}

export function agentBuilt(
  step: AdmittedAgentStep,
  stepId: number,
  replay: Replay,
  key: string,
  exemplar: JsonObject,
): AgentBuilt {
  // The executed flag as the row carries it, resolved once with the writer (callExecuted); the settlement writes
  // an unanswered call's flag as false where it was none (message-updater.ts tool.failed).
  const executed = new Map(
    step.parts.flatMap((part) =>
      part.kind === "call"
        ? [
            [
              part.call.action.action_id,
              settledFlag(part, callExecuted(part, exemplar), replay),
            ] as const,
          ]
        : [],
    ),
  );
  const kept = replayedParts(step, replay, executed);
  const content = kept.flatMap((part, index): AssistantPart[] => {
    switch (part.kind) {
      case "text": {
        const made = textPart(part, replay, key);

        return made === undefined ? [] : [made];
      }
      case "reasoning": {
        const reasoning = reasoningPart(part, kept.slice(index + 1), replay, key);

        return reasoning === undefined ? [] : [reasoning];
      }
      case "call":
        return callParts(part, replay, key, executed.get(part.call.action.action_id));
      default:
        return part satisfies never;
    }
  });
  const results = kept.flatMap((part): Built[] => {
    if (part.kind !== "call") return [];

    const { action } = part.call;
    if (executed.get(action.action_id) === true) return [];

    const asRead = partAsRead(part);
    const result = toolResult(part, false, asRead, replay.settled);
    if (result === undefined) return [];

    const flag = executed.get(action.action_id);
    const made: ToolResultPart = {
      type: "tool-result",
      id: action.action_id,
      name: action.name,
      result,
      ...(flag === undefined ? {} : { providerExecuted: flag }),
      ...(replay.model && asRead ? nativeOf(part.identity.native, key) : {}),
    };

    return [
      {
        message: Message.make({ role: "tool", content: [made] }),
        estimate: estimatePart(made),
        naming: { calls: stepId },
      },
    ];
  });

  return {
    assistant:
      content.length === 0
        ? undefined
        : {
            message: Message.make({ role: "assistant", content }),
            estimate: estimateContent(content),
            naming: { calls: stepId },
          },
    results,
  };
}

// The note that stands in for a media the request no longer carries (session/model-request.ts removedNote).
function removedNote(mime: string, name: string | undefined): string {
  const kind = modalityOf(Mime.essence(mime));
  if (kind === "image") return IMAGE_REMOVED;
  const label = kind === "pdf" ? "PDF" : (kind ?? "attachment");

  return `[This ${label} was removed to reduce the request size and is no longer available. Do not make claims about its contents from memory. If needed, read ${name ?? "the file"} again or ask the user to attach it again.]`;
}

/** A budget of the bound: bytes, and a count where one applies. */
interface Budget {
  readonly bytes: number;
  readonly count?: number;
}

// How many of the media, oldest first, fall before the cut (session/model-request.ts bound): replayed in order,
// the oldest dropped down to the target whenever the kept payload passes the trigger.
function cutBefore(sizes: readonly number[], trigger: Budget, target: Budget): number {
  let cut = 0;
  let kept = 0;
  sizes.forEach((size, index) => {
    kept += size;
    if (kept <= trigger.bytes && index + 1 - cut <= (trigger.count ?? Infinity)) return;
    while (kept > target.bytes || index + 1 - cut > (target.count ?? Infinity)) {
      kept -= sizes[cut] ?? 0;
      cut += 1;
    }
  });

  return cut;
}

/** One media as the budgets count it: its mime and the bytes it weighs. */
interface CountedMedia {
  readonly mime: string;
  readonly size: number;
}

// The media a part counts for the budgets (session/model-request.ts forEachMedia): a media part by its bytes, each
// file inside a content result by its data URI's length, a remote one as nothing.
function countedMedia(part: CanonicalPart): CountedMedia[] {
  if (part.type === "media") {
    return [{ mime: part.media.source.mediaType ?? "", size: mediaBytes(part.media) }];
  }
  if (part.type !== "tool-result" || part.result.type !== "content") return [];

  return part.result.value.flatMap((item) =>
    item.type === "file"
      ? [{ mime: item.mime, size: item.uri.startsWith("data:") ? item.uri.length : 0 }]
      : [],
  );
}

// The built messages with the media of one kind beyond the bound replaced by its note, the oldest first
// (session/model-request.ts bound).
function boundKind(
  history: readonly Built[],
  matches: (mime: string) => boolean,
  trigger: Budget,
  target: Budget,
): Built[] {
  const sizes = history
    .flatMap((built) => built.message.content.flatMap(countedMedia))
    .filter((media) => matches(media.mime))
    .map((media) => media.size);
  const cut = cutBefore(sizes, trigger, target);
  if (cut === 0) return [...history];

  let position = 0;

  return replaceMedia(history, (media) => {
    if (!matches(media.mime)) return undefined;
    const at = position;
    position += 1;
    // Remote media in the trimmed prefix only helps satisfy a count limit.
    if (at >= cut || (trigger.count === undefined && sizes[at] === 0)) return undefined;

    return removedNote(media.mime, media.name);
  });
}

/** A text or a file inside a tool's content result (@opencode/schema Tool.Content). */
type ContentItem = Extract<ToolResultPart["result"], { type: "content" }>["value"][number];

// The harness's media pass over every message (session/model-request.ts replaceMedia): a person's and a response's
// media parts, and the files inside a response's or a tool message's content result, each read as a SeenMedia; a
// text in place of the media where the pass says so, the sniffed mime where it names one; a changed message is
// counted again.
function replaceMedia(
  history: readonly Built[],
  replace: (media: SeenMedia) => MediaUpdate,
): Built[] {
  const mediaPart = (part: MediaPartInput): CanonicalPart => {
    const { source } = part.media;
    const inline = inlineOf(source);
    const update = replace({
      mime: source.mediaType ?? "",
      name: part.filename,
      inline,
      data: () => (inline === undefined ? undefined : bytesOf(inline)),
    });
    if (update === undefined) return part;
    if (typeof update === "string") return text(update);
    if (inline === undefined) return part;

    // The asset rebuilt from its source under the sniffed mime keeps its info and native data (Media.from).
    return { ...part, media: Media.from({ ...source, mediaType: update.mime }, part.media) };
  };
  const fileItem = (item: ContentItem): ContentItem => {
    if (item.type !== "file") return item;
    const base64 = DATA_URI.test(item.uri) ? item.uri.slice(item.uri.indexOf(",") + 1) : undefined;
    const update = replace({
      mime: item.mime,
      name: item.name,
      inline: base64 === undefined ? undefined : { kind: "base64", data: base64 },
      data: () => (base64 === undefined ? undefined : Buffer.from(base64, "base64")),
    });
    if (update === undefined) return item;
    if (typeof update === "string") return { type: "text", text: update };
    if (base64 === undefined) return { ...item, mime: update.mime };

    return { ...item, mime: update.mime, uri: `data:${update.mime};base64,${base64}` };
  };
  const resultPart = (part: CanonicalPart): CanonicalPart => {
    if (part.type !== "tool-result" || part.result.type !== "content") return part;
    const { result } = part;
    const value = result.value.map(fileItem);

    return value.every((item, index) => item === result.value[index])
      ? part
      : { ...part, result: { ...result, value } };
  };

  return history.map((built) => {
    const { message } = built;
    if (message.role === "system") return built;
    const content = message.content.map((part) => {
      if (part.type === "media") return mediaPart(part);

      return part.type === "tool-result" ? resultPart(part) : part;
    });
    if (content.every((part, index) => part === message.content[index])) return built;

    return {
      ...built,
      message: Message.make({ ...message, content } as Parameters<typeof Message.make>[0]),
      estimate: estimateContent(content),
    };
  });
}

// Each media the model takes, or the harness's error text in its place (session/model-request.ts
// unsupportedParts): the one check every message gets, a replayed window's as much as a step's.
function unsupportedParts(history: readonly Built[], takes: Takes): Built[] {
  return replaceMedia(history, (media) => unsupportedMedia(media, takes));
}

/**
 * The built messages as the harness prepares every request's (session/model-request.ts prepare): each media
 * the model takes or the harness's error text in its place, then the media budgets; a step's message and a
 * replayed window's message alike; `takes` is what the model's entry takes (providerEntryOf) and the API its
 * entrypoint speaks.
 */
export function prepared(history: readonly Built[], takes: Takes): Built[] {
  return boundMedia(unsupportedParts(history, takes));
}

// The built messages within the harness's media budgets (session/model-request.ts boundMedia): the images' base64
// bytes cut back from 25 MiB to 15 MiB, audio and video from 60 MiB or four items to 30 MiB or two, the oldest
// first, each removed one replaced by the harness's note.
function boundMedia(history: readonly Built[]): Built[] {
  const kindOf = (mime: string) => modalityOf(Mime.essence(mime));

  return boundKind(
    boundKind(
      history,
      (mime) => kindOf(mime) === "image",
      { bytes: IMAGE_BYTES_TRIGGER },
      { bytes: IMAGE_BYTES_TARGET },
    ),
    (mime) => kindOf(mime) === "audio" || kindOf(mime) === "video",
    AUDIO_VIDEO_TRIGGER,
    AUDIO_VIDEO_TARGET,
  );
}
