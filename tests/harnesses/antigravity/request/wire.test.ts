// Under a chat-completions gateway agy sends no image: what a kept image result's replay carries of its stored
// record (request/wire.ts, mediaLine), held to the measured shape; the derive's other rules are derive.test.ts's.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setInUnsafe } from "@thi.ng/paths";
import type { Action } from "../../../../src/atif/document/records.ts";
import { deriveRequest } from "../../../../src/harnesses/antigravity/request/derive.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import { writeConversation } from "../../../../src/harnesses/antigravity/store/store.ts";
import type { Placement } from "../../../../src/harnesses/contract/records/records.ts";
import { fieldPath } from "../../../../src/harnesses/contract/walk/paths.ts";
import { RECORD_KEYS } from "../../../../src/harnesses/contract/walk/walk.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { readFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import {
  CONVERSATION,
  filledFor,
  profileFixture,
  SAY_HELLO,
  withMediaResult,
  withScratch,
  withSteps,
} from "../harness/shared.ts";

// Every case writes a store under a scratch directory and reads it back.
setDefaultTimeout(STORE_CAP);

/** A home and a workspace under `dir`, nothing laid in either: the case reads the tool result alone. */
function placementIn(dir: string): Placement {
  const home = join(dir, "home");
  const workspace = join(dir, "workspace");
  mkdirSync(home, { recursive: true });
  mkdirSync(workspace, { recursive: true });

  return placedAt(home, workspace);
}

// Under a chat-completions gateway agy sends no image: a kept result step carrying one media entry replays its
// stored text and a line naming the image, its type, its size as agy counts it (a tie rounded to even, as Go
// prints it), and its source (GAPS `media`, measured on 1.6.7 under three catalog ids). Past the measured shape the
// derive refuses by the record's path on the caller's document, as a refusal of a kept record does.
test("a kept image result replays its stored text and agy's omitted-image line, the byte count in agy's units with a tie rounded to even; two entries, another medium, a size that is no count, or no text refuse by the record's path", async () => {
  const entry = (overrides: JsonObject = {}): JsonObject => ({
    mime_type: "image/png",
    display_name: "pic.png",
    source_uri: "file:///home/user/project/pic.png",
    uri: "/home/user/.gemini/antigravity-cli/brain/x/.tempmediaStorage/media_1.png",
    intrinsic_metadata: { size_bytes: "70", width_px: 1, height_px: 1 },
    ...overrides,
  });
  await withScratch(async (dir) => {
    const placement = placementIn(dir);
    const outputOf = async (name: string, media: readonly JsonObject[], stored?: string) => {
      const path = join(dir, `${name}.db`);
      writeConversation(path, withMediaResult(readFixture(CONVERSATION), media, stored));
      const document = await readTrajectory(path);
      const { profile, values } = filledFor(profileFixture(), document, placement);
      const request = deriveRequest(document, ownProfile(profile), SAY_HELLO, placement, values);
      const result = (request.messages ?? [])
        .flatMap((message) => message.parts)
        .find((part) => part.type === "tool_result" && part.call_id === "call_1");
      const text =
        result?.type === "tool_result"
          ? (result.parts ?? [])
              .flatMap((part) => (part.type === "text" ? [part.text] : []))
              .join("")
          : "";

      return (JSON.parse(text) as { output: string }).output;
    };
    const line = (size: string) =>
      `Showing binary file of type image/png (MediaResolution=high)\n\n[image "pic.png" (image/png, ${size}) at file:///home/user/project/pic.png; omitted: unsupported in tool results by this model]`;

    const sized = (size_bytes: string) => [entry({ intrinsic_metadata: { size_bytes } })];
    expect(await outputOf("bytes", [entry()])).toBe(line("70 B"));
    // A zero count leaves the stored record (proto3 drops a zero int64), so it reads back as metadata with no size.
    expect(await outputOf("zero", sized("0"))).toBe(line("0 B"));
    expect(await outputOf("kilo", sized("2084"))).toBe(line("2.0 KB"));
    expect(await outputOf("kilo-tie", sized("1280"))).toBe(line("1.2 KB"));
    expect(await outputOf("kilo-odd-tie", sized("1792"))).toBe(line("1.8 KB"));
    expect(await outputOf("mega", sized("1500084"))).toBe(line("1.4 MB"));
    expect(await outputOf("mega-tie", sized("1310720"))).toBe(line("1.2 MB"));
    expect(await outputOf("giga", sized("5368709120"))).toBe(line("5.0 GB"));

    // The record's path on the caller's document heads each refusal, under the action the result belongs to.
    const at = fieldPath("steps", 1, "actions", 0, ...RECORD_KEYS, "payload", "generic", "result");
    const refusal = (name: string, media: readonly JsonObject[]) =>
      expect(outputOf(name, media)).rejects.toMatchObject({
        name: "UnwritableDocumentError",
        harness: "antigravity",
        path: `${at}.media`,
      });
    await refusal("two", [entry(), entry()]);
    await expect(outputOf("two-again", [entry(), entry()])).rejects.toThrow(
      "2 media entries (image/png, image/png)",
    );
    await refusal("audio", [entry({ mime_type: "audio/wav", display_name: "clip.wav" })]);
    await refusal("negative", sized("-1"));
    await expect(outputOf("no-text", [entry()], "")).rejects.toMatchObject({
      name: "UnwritableDocumentError",
      path: at,
    });

    // The refusal names the action holding the record, which the reader pairs with another action's call where
    // the records stand exchanged: the pair's second call keeps the loaded record that now sits on the first action.
    const exchanged = join(dir, "exchanged.db");
    writeConversation(exchanged, readFixture(CONVERSATION));
    const read = await readTrajectory(exchanged);
    const steps = read.trajectory.trajectories[0]?.steps ?? [];
    const pairAt = steps.findIndex((step) => (step.actions ?? []).length === 2);
    const [first, second] = steps[pairAt]?.actions ?? [];
    if (first === undefined || second === undefined) throw new Error("the fixture changed shape");
    const loaded = setInUnsafe(
      second,
      [...RECORD_KEYS, "payload", "generic", "result", "media"],
      [entry(), entry()],
    ) as Action;
    const document = withSteps(read, (list) =>
      setInUnsafe(
        list,
        [pairAt, "actions"],
        [
          { ...first, extensions: loaded.extensions },
          { ...second, extensions: first.extensions },
        ],
      ),
    );
    const { profile, values } = filledFor(profileFixture(), document, placement);
    expect(() =>
      deriveRequest(document, ownProfile(profile), SAY_HELLO, placement, values),
    ).toThrow(
      expect.objectContaining({
        name: "UnwritableDocumentError",
        path: `${fieldPath("steps", pairAt, "actions", 0, ...RECORD_KEYS, "payload", "generic", "result")}.media`,
      }),
    );
  });
});
