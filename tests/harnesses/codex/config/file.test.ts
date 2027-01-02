// The home's config.toml as the loader reads the file, through the derive: a directory or bytes that are not UTF-8
// at its path refuse by name before any key is read, and a plain file derives.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Buffer } from "node:buffer";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { attempt } from "es-toolkit";
import { deriveRequest } from "../../../../src/harnesses/codex/request/derive.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { readFixtureDocument } from "../harness/fixtures.ts";
import {
  claiming,
  GO_ON,
  PROFILE_LITE,
  RECORDED,
  settingsOf,
  withPlacement,
} from "../request/helpers.ts";

setDefaultTimeout(STORE_CAP);

// Codex reads every config layer through one strict read (`read_file_text`, `load_user_config_layer` for the home):
// a home config.toml that is a directory, or whose bytes are not UTF-8, stops it before any turn as a layer's
// does, so the derive refuses both by name where it once read the directory as absent and the bytes with U+FFFD in
// place; a plain file is the control.
test("a home config.toml that is a directory or not UTF-8 refuses by name as a layer's does, and a plain one derives", async () => {
  const lite = await readFixtureDocument("lite.jsonl");
  const outcome = (lay: (file: string) => void): Promise<string> =>
    withPlacement({}, (laid) => {
      const file = join(laid.home, "config.toml");
      lay(file);
      const [error, request] = attempt(() =>
        deriveRequest(claiming(lite, laid), ownProfile(PROFILE_LITE), GO_ON, laid, RECORDED),
      );

      return request === null
        ? (error as Error).message.replace(file, "<home>")
        : JSON.stringify(settingsOf(request).text);
    });

  expect(await outcome((file) => mkdirSync(file))).toBe(
    "<home> cannot be read (EISDIR), which stops Codex before any turn, so no request is sent",
  );
  expect(await outcome((file) => writeFileSync(file, Buffer.from([0x23, 0x20, 0xff, 0x0a])))).toBe(
    "<home> is not UTF-8, which stops Codex before any turn, so no request is sent",
  );
  expect(await outcome((file) => writeFileSync(file, 'model_verbosity = "high"\n'))).toBe(
    '{"verbosity":"high"}',
  );
});
