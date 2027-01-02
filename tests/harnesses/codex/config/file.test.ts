// The home's config.toml as the loader reads the file, through the derive: a directory or bytes that are not UTF-8
// at its path refuse by name before any key is read, a plain file derives, and the TOML read keeps an indented,
// underscored count, passes a key under a table, and refuses a non-integer or a file that is not TOML by name.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Buffer } from "node:buffer";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { attempt } from "es-toolkit";
import { deriveRequest } from "../../../../src/harnesses/codex/request/derive.ts";
import { messageOf } from "../../../../src/shared/error.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { PROFILE, readFixtureDocument } from "../harness/fixtures.ts";
import {
  claiming,
  firstText,
  GO_ON,
  inputOf,
  PLACEMENT,
  PROFILE_LITE,
  RECORDED,
  requestFor,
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

// The home's config.toml is the user's own TOML, not the launcher's layout; the fixture's last count is 128.
test("config.toml is read as TOML: an indented, underscored count with an inline comment is the limit, a key under a table is not, zero is the limit too, a value that is no integer and a file that is not TOML are refused by name", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const compact = (home: string) =>
    requestFor(document, PROFILE, { type: "compact" }, { ...PLACEMENT, home }, RECORDED);
  const cases: [string, (home: string) => void][] = [
    [
      '# by hand\n  model_auto_compact_token_limit = 1_28 # the count\n\n[model_providers.verbatim]\nname = "verbatim"\nbase_url = "http://127.0.0.1:43121/v1"\nenv_key = "OPENAI_API_KEY"\nwire_api = "responses"\n',
      async (home) => expect((await compact(home)).tools).toEqual([]),
    ],
    [
      "[tui]\nmodel_auto_compact_token_limit = 1\n",
      async (home) => expect(firstText(inputOf(await compact(home)).at(-1))).toBe("Continue."),
    ],
    [
      'model_auto_compact_token_limit = "many"\n',
      async (home) => await expect(compact(home)).rejects.toThrow("Codex reads an integer there"),
    ],
    [
      // Zero is the limit, not the key absent: the fixture's 128 is past it, so the turn compacts. The comparison at
      // the limit exactly is pinned in resumed/switch.test.ts (128 against 128).
      "model_auto_compact_token_limit = 0\n",
      async (home) => expect((await compact(home)).tools).toEqual([]),
    ],
    [
      'model_auto_compact_token_limit =\napi_key = "sk-private-value"\n',
      async (home) => {
        let thrown = "";
        try {
          await compact(home);
        } catch (error) {
          thrown = messageOf(error);
        }
        expect(thrown).toMatch(/config\.toml:\d+:\d+ is not TOML$/);
        expect(thrown).not.toContain("sk-private-value");
      },
    ],
  ];
  for (const [config, check] of cases) {
    await withPlacement({ "home/config.toml": config }, (laid) => check(laid.home));
  }
});
