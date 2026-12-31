// What a profile keeps of a harness version's settings surface under one model string: which keys and variables
// the vendor publishes and the pinned binary carries, what each did to the request when the build laid it in the
// user settings file, and the anchored edits that reproduce the effect. Nothing here names a key or a value of any
// harness: the build measures them and the reader applies what was measured; a key, a value, or a turn the profile
// does not cover refuses by name.

import addFormats from "ajv-formats";
import type { JsonObject, JsonValue } from "../../../shared/json.ts";

declare const POINTER: unique symbol;

// RFC 6901 as ajv-formats spells it: the one rule, here for a pointer made in memory and in the profile schema's
// `json-pointer` format for a stored one. The plug-in types every format as `Format`; this one is a RegExp.
const JSON_POINTER = addFormats.get("json-pointer") as RegExp;

/** The scopes in the order the harness merges their files; the first is where every candidate is measured first. */
export const SCOPES: readonly [Scope, ...Scope[]] = ["user", "project", "local"];

/** The pointer token the candidates spell an open map's unnamed key with: RFC 6901's end-of-list token. */
export const OPEN_TOKEN = "-";

/** The key that names a settings file's own schema, which no harness reads as a setting. */
export const SCHEMA_KEY = "$schema";

/** Whether a schema's domain is finite, every value of it a probe can lay: an enum, a const, or a boolean. */
export function isFiniteDomain(schema: JsonObject): boolean {
  return "enum" in schema || "const" in schema || schema.type === "boolean";
}

/** An RFC 6901 pointer: into a settings file (`/permissions/deny`), a request (`/body/output_config/effort`), or a setting's own value (`` for the whole, `/commit` for a field); `pointerOf` is the one way to one. */
export type Pointer = string & { readonly [POINTER]: true };

/** Where an op's value comes from: a literal the build recorded, or the user's own setting at `at`, a pointer inside the setting's value. */
export type OpValue =
  | { readonly kind: "literal"; readonly value: JsonValue }
  | { readonly kind: "input"; readonly at: Pointer };

/** One line an edit inserts: as written, or the user's value between a prefix and a suffix. */
export type TextLine =
  | { readonly kind: "literal"; readonly text: string }
  | {
      readonly kind: "input";
      readonly at: Pointer;
      readonly prefix: string;
      readonly suffix: string;
    };

/** One run of lines replaced inside a text: the unchanged lines just before it (none at the text's start), the lines taken out, the lines put in. The anchor and the removed run together match one place, or the edit refuses. */
export interface TextEdit {
  readonly anchor: readonly string[];
  readonly remove: readonly string[];
  readonly insert: readonly TextLine[];
}

/** How one item of a list is found without its index: by a field whose value is unique in the list, or by a line of a text leaf inside it that no other item's text holds. */
export type ItemAnchor =
  | { readonly kind: "field"; readonly key: string; readonly equals: OpValue }
  | { readonly kind: "text"; readonly leaf: Pointer; readonly line: string };

/** One item of a list in the request, anchored. */
export interface ItemSite {
  readonly list: Pointer;
  readonly item: ItemAnchor;
}

/** A text leaf of the request: at a fixed pointer, or at `leaf` inside an anchored list item. */
export type TextSite =
  | { readonly kind: "fixed"; readonly at: Pointer }
  | { readonly kind: "item"; readonly site: ItemSite; readonly leaf: Pointer };

/** An edit inside one list item, by a pointer relative to the item. */
export type ItemOp =
  | { readonly kind: "set"; readonly at: Pointer; readonly value: OpValue }
  | { readonly kind: "remove"; readonly at: Pointer };

/** One edit the setting makes to the control request, anchored by what the item is rather than where it sits; an anchor matching no item or several refuses. */
export type WireOp =
  | { readonly kind: "set"; readonly at: Pointer; readonly value: OpValue }
  | { readonly kind: "remove"; readonly at: Pointer }
  | { readonly kind: "remove_item"; readonly site: ItemSite }
  | {
      readonly kind: "insert_item";
      readonly list: Pointer;
      readonly after: ItemAnchor | null;
      readonly item: JsonValue;
    }
  | {
      readonly kind: "patch_item";
      readonly site: ItemSite;
      readonly ops: readonly [ItemOp, ...ItemOp[]];
    }
  | {
      readonly kind: "edit_text";
      readonly site: TextSite;
      readonly edits: readonly [TextEdit, ...TextEdit[]];
    };

/** What one probed value did: nothing; an effect the ops reproduce; a change no op reproduces, at these wire leaves; a change the build's two runs of the value disagreed on, at these wire leaves (`exit` where one run exited, `stderr` where one drew the binary's report); the binary's own refusal of the file or of the entry, in its words. */
export type ValueCase = { readonly value: JsonValue } & (
  | { readonly kind: "quiet" }
  | { readonly kind: "effect"; readonly ops: readonly [WireOp, ...WireOp[]] }
  | { readonly kind: "unrenderable"; readonly leaves: readonly [string, ...string[]] }
  | { readonly kind: "unstable"; readonly leaves: readonly [string, ...string[]] }
  | { readonly kind: "rejected"; readonly report: string }
  | { readonly kind: "skipped"; readonly report: string }
);

/**
 * What the probes of one key read together: quiet at every value probed, which the reader holds a value to (the
 * probed values, a finite domain, an open map's key); a case
 * per value, applied at that value alone; or one templated op list every verified value reproduced, applied to any
 * value the schema admits, the listed values excepted, each its own case.
 */
export type EntryReading =
  | { readonly kind: "quiet"; readonly probed: readonly [JsonValue, ...JsonValue[]] }
  | { readonly kind: "by_value"; readonly cases: readonly [ValueCase, ...ValueCase[]] }
  | {
      readonly kind: "parametric";
      readonly ops: readonly [WireOp, ...WireOp[]];
      readonly verified: readonly [JsonValue, JsonValue, ...JsonValue[]];
      readonly except: readonly ValueCase[];
    };

/** What the probes of one key or variable were taken of: the key's whole value, or each element of its list. */
export type ProbeUnit = "value" | "element";

/**
 * One key or variable of the settings surface: never run, since the pinned binary's bytes lack its name; never run,
 * since no value could be drawn from its schema; or measured, with the schema a user's value is held to, the files
 * the reading held in, and the reading.
 */
export type SettingEntry =
  | { readonly kind: "absent" }
  | { readonly kind: "unsampled"; readonly why: string; readonly schema: JsonObject }
  | {
      readonly kind: "measured";
      readonly unit: ProbeUnit;
      readonly schema: JsonObject;
      readonly scopes: readonly [Scope, ...Scope[]];
      readonly reading: EntryReading;
    };

/** One place the candidate list came from, at the build: the published schema or a vendor page, by URL, with the digest of the text read. */
export interface SettingsSource {
  readonly kind: "schema" | "page";
  readonly url: string;
  readonly digest: string;
  readonly fetched_at: string;
}

/** The turn the harness is at: opening or reopening a session, continuing one it has open, or compacting one. */
export type Situation = "opening" | "continuing" | "compaction";

/** One of the harness's settings files, by what it applies to: the user's every project, one project for everyone, one project for the user alone. */
export type Scope = "user" | "project" | "local";

/** What the probes covered: the turns, the files, and the placement's features (a memory file, a git tree) present while they ran; a setting applies at a covered turn alone. */
interface SettingsCoverage {
  readonly situations: readonly [Situation, ...Situation[]];
  readonly scopes: readonly [Scope, ...Scope[]];
  readonly placement: readonly string[];
}

/** The settings surface as the build measured it: the sources, the coverage, and one entry per pointer into the settings file, the `/env/<name>` pointers among them where the harness keeps its variables in the file. */
export interface SettingsProfile {
  readonly sources: readonly [SettingsSource, ...SettingsSource[]];
  readonly coverage: SettingsCoverage;
  readonly entries: Readonly<Record<string, SettingEntry>>;
}

/**
 * `text` as a pointer: the empty string, or `/` followed by tokens whose `~` and `/` are escaped (RFC 6901).
 *
 * @throws {Error} the text is not a pointer
 */
export function pointerOf(text: string): Pointer {
  if (JSON_POINTER.test(text)) return text as Pointer;

  throw new Error(
    `${JSON.stringify(text)} is no JSON pointer: empty, or /-led tokens with ~ as ~0 and / as ~1`,
  );
}
