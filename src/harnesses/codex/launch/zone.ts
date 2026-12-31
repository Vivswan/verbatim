// The IANA zone Codex names in its environment context, read as its iana-time-zone crate reads it
// (`local_time_context` in session/turn_context.rs at the tag; the crate at 0.1.65): on Linux the /etc/localtime
// link's target past a zoneinfo prefix, else /etc/timezone's text (empty for an empty file, which Codex prints as an
// empty element), else `Etc/UTC`, which Codex supplies where the crate finds none; the TZ variable is never read, so
// the zone is the root filesystem's, the image's under the container fence. The crate's OpenWrt route
// (/etc/config/system) is not read. On other platforms the crate asks the system, which Intl's reading equals while
// no TZ variable is set; a TZ set there is Intl's alone (unmeasured).

import { readFileSync, readlinkSync } from "node:fs";
import { platform } from "node:os";
import { join } from "node:path";
import { processZone } from "../../../profile/measure/slots.ts";
import type { SlotValueRule } from "../../contract/records/records.ts";

// The link the crate reads first, under the root.
const LOCALTIME_LINK = "etc/localtime";

// The file the crate reads where the link names no zone, under the root.
const TIMEZONE_FILE = "etc/timezone";

// The link targets the crate takes a zone name after, systemd's rule: absolute or relative, and NixOS's own place.
const ZONEINFO_PREFIXES = [
  "/usr/share/zoneinfo/",
  "../usr/share/zoneinfo/",
  "/etc/zoneinfo/",
  "../etc/zoneinfo/",
];

// The zone Codex supplies where the crate finds none.
const FALLBACK_ZONE = "Etc/UTC";

// The zone the localtime link names: its target past the prefix; none for no link or a target under no prefix.
function linkedZone(root: string): string | undefined {
  let target: string;
  try {
    target = readlinkSync(join(root, LOCALTIME_LINK));
  } catch {
    return undefined;
  }

  const prefix = ZONEINFO_PREFIXES.find((candidate) => target.startsWith(candidate));

  return prefix === undefined ? undefined : target.slice(prefix.length);
}

// The zone the timezone file names, its trailing whitespace off; none for no file.
function fileZone(root: string): string | undefined {
  try {
    return readFileSync(join(root, TIMEZONE_FILE), "utf8").trimEnd();
  } catch {
    return undefined;
  }
}

/** The zone a Linux root names: the localtime link, else the timezone file, as the crate reads them, else Codex's `Etc/UTC`. */
export function linuxZone(root = "/"): string {
  return linkedZone(root) ?? fileZone(root) ?? FALLBACK_ZONE;
}

/** The zone Codex names where it runs: the root's on Linux, the system's elsewhere. */
export function rootZone(): string {
  return platform() === "linux" ? linuxZone() : processZone();
}

/** The timezone slot's rule for this harness: the root's zone, which `slotSite` places after the environment context's tag. */
export const zoneRule: SlotValueRule = {
  note: "the IANA zone the root names, as Codex reads it: the /etc/localtime link's target past a zoneinfo prefix, else /etc/timezone, else Etc/UTC, TZ unread; the system's zone off Linux",
  value: rootZone,
};
