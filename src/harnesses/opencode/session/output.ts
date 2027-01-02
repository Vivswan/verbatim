// A tool result as the store keeps it. 2.7.0 cuts a result past its limits as the tool returns it, never at replay
// (tool-output.ts truncate over every tool's result, shell.ts capture over the shell tool's own): the whole text
// goes to a file beside the store, the row's first text becomes the head, the cut note and the tail, and the row's
// metadata says so. The writer cuts a fresh result the same way and names the file as the harness would under the
// store, the reader takes the whole text back from that file, and the derive renders the row the writer builds, so
// a written session replays as the harness's own does (gaps/opencode.md `tool-output`).
//
// The limits are the package's: the configuration key that moves them is refused by name before any write or
// derive (provider.ts READ_KEYS).

import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DIRECTORY as SHELL_DIRECTORY } from "@opencode/core/shell";
import { name as SHELL_TOOL } from "@opencode/core/tool/plugin/shell";
import {
  cutNote,
  DIRECTORY,
  keepEnds,
  MAX_BYTES,
  MAX_LINES,
  newlinesIn,
} from "@opencode/core/tool-output";
import { sha256Urn } from "../../../atif/document/blobs.ts";
import type { Sha256Urn } from "../../../atif/document/records.ts";
import { isFileSync } from "../../../shared/fs.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import type { TextPartData, ToolResultItem } from "../harness/records.ts";
import { derivedParts, spelledId } from "./util.ts";

// The shell tool keeps every command's output in a file of its own under the project's folder, named as the
// command starts; the tool-output folder holds the whole text of any other cut result, named as it completes.
const TOOL_OUTPUT_PREFIX = "tool_";
const SHELL_OUTPUT_PREFIX = "sh_";
const SHELL_OUTPUT_SUFFIX = ".out";

// The cut note as cutNote spells it, a line of its own between blank lines or at the text's end: the lines or
// bytes cut (the bytes alone where the line count was unknown), then the saved-file clause; a save that failed
// names no file. The last such line is the row's own, a head reprinting an earlier note standing before it.
const SAVED_NOTE =
  /(?:^|\n\n)\[(?:(?:part of )?lines? \d+(?:-\d+)? of \d+ cut \([^()\n]+\)|[^\n[\]]+ cut); full output saved to ([^\n]+)\](?=\n\n|$)/g;

/** Where a session's store keeps the files beside its rows: the data directory the database sits in, the session's id and the project's id, which the writer and the derive spell the files' names under. */
export interface StoreSite {
  readonly dataDir: string;
  readonly sessionId: string;
  readonly projectId: string;
}

/** A whole output the writer lays beside the store, at the path the row's note names. */
export interface SavedOutput {
  readonly path: string;
  readonly text: string;
}

/** A result's text items as the store keeps them, and the metadata the cut leaves: `truncated`, with the file's path where the tool-output rule cut. */
export interface StoredOutput {
  readonly content: readonly TextPartData[];
  readonly metadata: JsonObject;
}

/** The instants a call's row records beside its creation, the ones a saved output's name is spelled from. */
export interface CallInstants {
  readonly ran?: number;
  readonly completed?: number;
}

/** A cut result's row as the reader and the writer see it: its items and the metadata the cut left. */
export interface CutState {
  readonly content: readonly ToolResultItem[];
  readonly metadata: unknown;
}

/** A result's items with the whole text back in the first text's place, and that whole's digest where a file gave it. */
export interface WholeOutput {
  readonly content: readonly ToolResultItem[];
  readonly restored?: Sha256Urn;
}

// The text the harness measures and saves: the text items joined, a newline between two unless the first ends in one.
function joinedText(items: readonly TextPartData[]): string {
  return items.reduce(
    (joined, item) =>
      joined === "" || joined.endsWith("\n") ? joined + item.text : `${joined}\n${item.text}`,
    "",
  );
}

// The line count the harness measures (tool-output.ts countLines): none for an empty text, else one more than the newlines before the last character.
function lineCount(text: string, bytes: Buffer): number {
  if (text === "") return 0;

  return newlinesIn(bytes) + (text.endsWith("\n") ? 0 : 1);
}

/** Whether a call's result is kept in the shell tool's own file, by the tool's name. */
function shellOutput(name: string): boolean {
  return name === SHELL_TOOL;
}

// What the harness measures and saves of a result: the shell tool's command output alone (its first item, the
// exit notice its own item after it, measured on a nonzero exit), every other tool's text items joined.
function measuredText(items: readonly TextPartData[], name: string): string {
  return shellOutput(name) ? (items[0]?.text ?? "") : joinedText(items);
}

// Whether the harness cuts a text: past 2000 lines or 50 KiB.
function pastLimits(text: string): boolean {
  const bytes = Buffer.from(text, "utf8");

  return lineCount(text, bytes) > MAX_LINES || bytes.length > MAX_BYTES;
}

/** Whether the harness would store these several text items as one cut text, losing their bounds: any tool but the shell, whose cut takes its first item alone, past the limits over the items joined. */
export function collapsesTexts(name: string, items: readonly TextPartData[]): boolean {
  return !shellOutput(name) && items.length > 1 && pastLimits(joinedText(items));
}

/** The digest the reader marks a restored whole output with, which the writer compares an output against: over the items' texts as a JSON list, so a moved item boundary or a dropped final newline changes it where the joined text would not. */
export function wholeDigest(items: readonly TextPartData[]): Sha256Urn {
  return sha256Urn(Buffer.from(JSON.stringify(items.map((item) => item.text)), "utf8"));
}

/**
 * The file the store keeps a call's whole output in under `site`, spelled as the plug-in spells a session id it
 * mints (an instant as the time part, the digest of the session and call ids as the tail, both parts the digest's
 * for an untimed call): the shell tool's `shell/<project>/sh_<id>.out`, named as the command starts, else
 * `tool-output/tool_<id>`, named as the call completes.
 */
export function outputFile(
  site: StoreSite,
  call: { readonly id: string; readonly name: string },
  at: CallInstants,
): string {
  const parts = derivedParts(`${site.sessionId}/${call.id}`);
  if (shellOutput(call.name)) {
    const name = spelledId(SHELL_OUTPUT_PREFIX, at.ran ?? parts.time, parts.tail);

    return join(site.dataDir, SHELL_DIRECTORY, site.projectId, `${name}${SHELL_OUTPUT_SUFFIX}`);
  }

  const name = spelledId(TOOL_OUTPUT_PREFIX, at.completed ?? at.ran ?? parts.time, parts.tail);

  return join(site.dataDir, DIRECTORY, name);
}

// The head, the note naming the lines or bytes cut and `file`, and the tail, each part less one trailing newline
// and a blank line between them (tool-output.ts truncate, shell.ts capture: one assembly).
function cutText(text: string, file: string): string {
  const bytes = Buffer.from(text, "utf8");
  const ends = keepEnds(bytes, bytes, 0, bytes.length, MAX_BYTES, MAX_LINES);

  return [
    ends.start.toString("utf8"),
    cutNote(ends, lineCount(text, bytes), `full output saved to ${file}`),
    ends.end.toString("utf8"),
  ]
    .filter((part) => part !== "")
    .map((part) => part.replace(/\r?\n$/, ""))
    .join("\n\n");
}

/**
 * A result as the harness stores it: whole, with `truncated` false, while the text it measures is within 2000
 * lines and 50 KiB; past either, that text's head and tail around the cut note, `truncated` true. The shell tool
 * cuts its command output, the first item, and keeps the exit notice after it as its own item, its metadata naming
 * its job status and no file (shell.ts, measured on a nonzero exit); any other tool cuts its text items joined,
 * every other text item dropped, and names the file under `outputPath` (tool-output.ts).
 */
export function storedOutput(
  items: readonly TextPartData[],
  file: string,
  name: string,
): StoredOutput & { readonly saved?: SavedOutput } {
  const text = measuredText(items, name);
  const cut = pastLimits(text);
  const shell = shellOutput(name);
  const metadata: JsonObject = {
    ...(shell ? { status: "completed" } : {}),
    truncated: cut,
    ...(cut && !shell ? { outputPath: file } : {}),
  };
  if (!cut) return { content: items, metadata };

  const shown: TextPartData = { type: "text", text: cutText(text, file) };
  const content = shell ? [shown, ...items.slice(1)] : [shown];

  return { content, metadata, saved: { path: file, text } };
}

/** A stored tool state as the writer reads it off a record, with no items where it holds none. */
export function cutStateOf(state: JsonObject): CutState {
  return {
    content: Array.isArray(state.content) ? (state.content as ToolResultItem[]) : [],
    metadata: state.metadata,
  };
}

// The file a cut row keeps its whole output in: the one its metadata names (tool-output.ts outputPath); for the
// shell tool, whose metadata names none, the one its first text's note names; none for an uncut result, or a note
// saying the save failed.
function savedOutputFile(state: CutState, name: string): string | undefined {
  const { metadata } = state;
  if (!isJsonObject(metadata) || metadata.truncated !== true) return undefined;
  if (typeof metadata.outputPath === "string") return metadata.outputPath;
  if (!shellOutput(name)) return undefined;

  const first = state.content.find((item) => item.type === "text");
  if (first?.type !== "text") return undefined;

  return [...first.text.matchAll(SAVED_NOTE)].at(-1)?.[1];
}

/**
 * Where a cut result's whole output may stand: the path the row names; its own place under this store's data
 * directory, the harness's layout (the session's files copied to another home, locate.ts `files`); its name under
 * this store's tool-output folder, where the writer lays a restored output (carriedOutput).
 */
interface OutputPlaces {
  readonly recorded: string;
  readonly own: string;
  readonly carried: string;
}

function outputPlaces(state: CutState, name: string, dataDir: string): OutputPlaces | undefined {
  const recorded = savedOutputFile(state, name);
  if (recorded === undefined) return undefined;

  const file = basename(recorded);
  const carried = join(dataDir, DIRECTORY, file);
  const own = shellOutput(name)
    ? join(dataDir, SHELL_DIRECTORY, basename(dirname(recorded)), file)
    : carried;

  return { recorded, own, carried };
}

/**
 * The file holding a cut result's whole output as the reader finds it: at the path the row names, else at its own
 * place under this store, else by its name under this store's tool-output folder; none where the row is not cut or
 * no file stands (the harness's seven-day cleanup takes its own tool_ and shell files, never a carried sh_ copy
 * under tool-output).
 */
function savedOutputPath(state: CutState, name: string, dataDir: string): string | undefined {
  const places = outputPlaces(state, name, dataDir);

  return places === undefined
    ? undefined
    : [places.recorded, places.own, places.carried].find(isFileSync);
}

/**
 * The file holding a cut result's whole output as this store holds it under its own home: at its own place, else
 * by its name under this store's tool-output folder; none where the row is not cut or this store holds no copy (the
 * path the row names is the harness's where it lies elsewhere, not this store's file).
 */
export function storedOutputPath(
  state: CutState,
  name: string,
  dataDir: string,
): string | undefined {
  const places = outputPlaces(state, name, dataDir);

  return places === undefined ? undefined : [places.own, places.carried].find(isFileSync);
}

/**
 * The whole output a cut result's file holds, in the first text item's place, with the digest of the items it
 * gives back (savedOutputPath); the items as stored and no digest where no file stands.
 */
export function wholeOutput(state: CutState, name: string, dataDir: string): WholeOutput {
  const { content } = state;
  const path = savedOutputPath(state, name, dataDir);
  const first = content.findIndex((item) => item.type === "text");
  if (path === undefined || first === -1) return { content };

  const whole = readFileSync(path, "utf8");
  const restored = content.map((item, index) =>
    index === first ? { ...item, text: whole } : item,
  );
  const texts = restored.filter((item): item is TextPartData => item.type === "text");

  return { content: restored, restored: wholeDigest(texts) };
}

/**
 * The whole output the reader restored from a cut row's file, to lay under this store's own tool-output folder by
 * the recorded file's name, so a read of this store finds it once the recorded path is gone (the row's note keeps
 * naming that path, as the harness's own does when a home moves): the text the harness saved, the shell tool's
 * command output alone.
 */
export function carriedOutput(
  items: readonly TextPartData[],
  state: CutState,
  name: string,
  dataDir: string,
): SavedOutput | undefined {
  const recorded = savedOutputFile(state, name);
  if (recorded === undefined) return undefined;

  return { path: join(dataDir, DIRECTORY, basename(recorded)), text: measuredText(items, name) };
}
