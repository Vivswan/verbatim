// A data URL taken apart once, for every reader and writer that meets one: a harness store may carry an image as
// one, the cross-harness walk compares a source by what such a URL is read into, and a request keeps an inline
// image's base64 as the URL spells it.
import { attempt } from "es-toolkit";
import { base64 as base64Codec } from "rfc4648";

// RFC 2397: the scheme and the base64 flag are case-insensitive, the flag is the head's last parameter, the media
// type is `type/subtype` or absent, and the payload is percent-encoded, so its escapes are undone before base64. A
// fragment after `#` is no part of the resource (RFC 3986 section 3.5). The head splits on its raw `;` and the
// first raw `,` before any component is decoded (RFC 3986 section 2.4); a parameter is an RFC 2045 token, `=`,
// and a value whose raw text is nonempty url characters with no raw tspecial, a tspecial reaching it as a `%XX`
// escape alone, since RFC 2397 section 3 has no quoted-string value in a data URL (the quote is no url character)
// and percent-encodes instead; a value that decodes to a quoted string is refused with the URL.
const DATA_URL = /^data:(?<head>[^,]*),(?<data>.*)$/is;
const FRAGMENT = /#.*$/s;
const BASE64_FLAG = /;base64$/i;
const PERCENT_ESCAPE = /%([0-9a-f]{2})/gi;
// RFC 2396 url characters (unreserved and reserved) less the RFC 2045 tspecials, or a percent escape.
const RAW_VALUE = /^(?:[A-Za-z0-9\-_.!~*'+$&]|%[0-9A-Fa-f]{2})+$/;
// RFC 2045 section 5.1: a token is one or more printable ASCII characters outside space and the tspecials.
const TSPECIALS: ReadonlySet<string> = new Set([...'()<>@,;:\\"/[]?=']);

/** A data URL as RFC 2397 has it. */
export interface DataUrl {
  /** The media type the head names when it is one as RFC 2045 spells it, else none. */
  readonly media: string | undefined;

  /** Whether the head ends in the base64 flag. */
  readonly base64: boolean;

  /** The data with its escapes undone and nothing else changed: a base64 spelling as written, canonical or not. */
  readonly payload: string;

  /** The payload's bytes, when the flag names base64 and the payload is base64 as RFC 4648 spells it, strictly. */
  readonly bytes: Uint8Array | undefined;
}

function isToken(text: string): boolean {
  return (
    text.length > 0 &&
    [...text].every((char) => {
      const code = char.charCodeAt(0);

      return code > 0x20 && code < 0x7f && !TSPECIALS.has(char);
    })
  );
}

/** Whether `text` is a media type as RFC 2045 spells one: a token, a slash, a token. */
export function isMediaType(text: string): boolean {
  const [type, subtype, ...rest] = text.split("/");

  return (
    rest.length === 0 &&
    type !== undefined &&
    subtype !== undefined &&
    isToken(type) &&
    isToken(subtype)
  );
}

// RFC 4648 sections 3.3 and 3.5, rfc4648's strict parse: the alphabet in padded groups of four, no line break or
// other character ignored, and no bit left over in the last group. Not the data-urls package: its WHATWG processor
// strips whitespace and decodes non-canonical base64 (`QUJD\n`, `QUJ`), which this parser refuses, so one base64
// spelling names a blob once the percent escapes are undone, where the store keys blobs by digest.
function decodedBase64(payload: string): Uint8Array | undefined {
  const [, bytes] = attempt(() => base64Codec.parse(payload));

  return bytes ?? undefined;
}

// Code units, not whatwg-url's UTF-8 bytes (percentDecodeString): the token grammar, the quote check and the strict
// base64 parse judge a byte and a code unit above 0x7f alike (`%C3%A9` and a literal e-acute fail the media type
// either way, the test's controls), and the payload carries the code units as decoded.
function percentDecoded(text: string): string {
  return text.replace(PERCENT_ESCAPE, (_escape, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

// A parameter of the head as the file's head comment reads it: a token attribute, `=`, and a raw value the
// grammar admits, which decodes to anything but a quoted string.
function isParameter(parameter: string): boolean {
  const at = parameter.indexOf("=");
  if (at === -1) return false;

  const raw = parameter.slice(at + 1);

  return (
    isToken(percentDecoded(parameter.slice(0, at))) &&
    RAW_VALUE.test(raw) &&
    !percentDecoded(raw).startsWith('"')
  );
}

/** The data URL `url` is, or nothing when it is not one. */
export function dataUrlOf(url: string): DataUrl | undefined {
  const groups = DATA_URL.exec(url.replace(FRAGMENT, ""))?.groups;
  if (groups?.head === undefined || groups.data === undefined) return undefined;

  const base64 = BASE64_FLAG.test(groups.head);
  // The head splits on its delimiters before any component is decoded (RFC 3986 section 2.4), so an escaped
  // delimiter inside a value stays in the value; a parameter is `token=value` (RFC 2045 section 5.1).
  const [media = "", ...parameters] = groups.head.replace(BASE64_FLAG, "").split(";");
  if (!parameters.every((parameter) => isParameter(parameter))) return undefined;

  const type = percentDecoded(media);
  const payload = percentDecoded(groups.data);
  return {
    media: isMediaType(type) ? type : undefined,
    base64,
    payload,
    bytes: base64 ? decodedBase64(payload) : undefined,
  };
}
