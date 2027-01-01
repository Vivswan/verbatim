// An external fact: how Codex's iana-time-zone crate (0.1.65 at the tag) names the zone on Linux, which the
// environment context's `<timezone>` element prints (GAPS `timezone`): the /etc/localtime link's target past one
// of four zoneinfo prefixes, else /etc/timezone's text, and never TZ; `Etc/UTC` is Codex's own where the crate
// finds none. Each root is planted so the reading's branch is the test's own fact.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linuxZone } from "../../../../src/harnesses/codex/launch/zone.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

/** What a case plants under the root's etc: the localtime link's target, a regular localtime file, the timezone file's text. */
interface Planted {
  readonly link?: string;
  readonly regular?: true;
  readonly file?: string;
}

test.each<[string, Planted, string]>([
  ["an absolute zoneinfo link", { link: "/usr/share/zoneinfo/Europe/Paris" }, "Europe/Paris"],
  ["a relative zoneinfo link", { link: "../usr/share/zoneinfo/Asia/Tokyo" }, "Asia/Tokyo"],
  ["a NixOS link", { link: "/etc/zoneinfo/UTC" }, "UTC"],
  ["a relative NixOS link", { link: "../etc/zoneinfo/Etc/UTC" }, "Etc/UTC"],
  [
    "a link under no prefix, beside a timezone file",
    { link: "/opt/tz/America/Lima", file: "America/Lima\n" },
    "America/Lima",
  ],
  ["a regular localtime file beside a timezone file", { regular: true, file: "UTC\n" }, "UTC"],
  ["a timezone file alone", { file: "Pacific/Auckland" }, "Pacific/Auckland"],
  ["an empty timezone file", { file: "" }, ""],
  ["a link under no prefix and no timezone file", { link: "/opt/tz/UTC" }, "Etc/UTC"],
  ["an etc with neither", {}, "Etc/UTC"],
])("linuxZone reads %s as Codex does", (_case, planted, zone) => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-zone-"));
  const etc = join(scratch.path, "etc");
  mkdirSync(etc);
  if (planted.link !== undefined) symlinkSync(planted.link, join(etc, "localtime"));
  if (planted.regular) writeFileSync(join(etc, "localtime"), "TZif2");
  if (planted.file !== undefined) writeFileSync(join(etc, "timezone"), planted.file);

  expect(linuxZone(scratch.path)).toBe(zone);
});
