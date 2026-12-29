// The retained-record contract of this plug-in over the hand-authored rollouts: the leaves the writer owns on read
// back, what an edit rebuilds while the kept line's other keys ride, where a kept line's timestamp is the record's
// own, and the open GAPS rows the contract leaves, each with the test that would close it.
import { expect, test } from "bun:test";
import type { Step } from "../../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/codex/session/unsupported.ts";
import { extensionOf } from "../../../../src/harnesses/codex/session/util.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { covered } from "../../census/record-census.ts";
import {
  at,
  expectOwned,
  type Owned,
  pathsUnder,
  planted,
  residueOf,
  without,
} from "../../census/record-contract.ts";
import {
  firstText,
  readFixtureDocument,
  replacing,
  stepsOf,
  withHome,
  writeInto,
} from "../harness/fixtures.ts";

const NS = VERBATIM_EXTENSION_NAMESPACE;

const { step: stepKeys } = pathsUnder(["extensions", NS]);

const TEXT_TURN = "text-turn.jsonl";
const TOOL_CALLS = "tool-calls.jsonl";
const COMPACTION = "compaction.jsonl";
const TWO_MESSAGES = "two-messages.jsonl";
const IMAGE_TURN = "reasoning-and-custom-tool.jsonl";

// The steps the cases read: the text turn's response (a message and a usage record) and the person's turn before
// it, the tool-calls rollout's first response (a message, a call, an output), the compaction, the three-message
// response, and the person's turn carrying a text and an image.
const RESPONSE = 4;
const PERSON = 3;
const CALLING = 4;
const COMPACTED = 5;
const THREE_MESSAGES = 2;
const WITH_IMAGE = 3;

const ZERO_USAGE = {
  input_tokens: 0,
  cached_input_tokens: 0,
  cache_write_input_tokens: 0,
  output_tokens: 0,
  reasoning_output_tokens: 0,
  total_tokens: 0,
};

// A leaf the writer owns on read back: a valid value planted there conflicts with what the writer derives, passes
// the walk unnamed, and comes back as the fixture's own.
const OWNED: readonly OwnedIn[] = [
  {
    label: "a kept item's history sequence",
    rollout: TEXT_TURN,
    keys: stepKeys(RESPONSE, "items", 0, "line", "metadata", "history_sequence"),
    plant: 50,
  },
  {
    label: "a usage record's turn id",
    rollout: TEXT_TURN,
    keys: stepKeys(RESPONSE, "usage", "payload", "turn_id"),
    plant: "other-turn",
  },
  {
    label: "a usage record's root turn id",
    rollout: TEXT_TURN,
    keys: stepKeys(RESPONSE, "usage", "payload", "root_turn_id"),
    plant: "other-turn",
  },
  {
    label: "a usage record's turn total",
    rollout: TEXT_TURN,
    keys: stepKeys(RESPONSE, "usage", "payload", "turn_token_usage"),
    plant: ZERO_USAGE,
  },
  {
    label: "a usage record's thread total",
    rollout: TEXT_TURN,
    keys: stepKeys(RESPONSE, "usage", "payload", "thread_token_usage"),
    plant: ZERO_USAGE,
  },
  {
    label: "a usage record's model",
    rollout: TEXT_TURN,
    keys: stepKeys(RESPONSE, "usage", "payload", "model"),
    plant: "other-model",
  },
  {
    label: "a usage record's response id",
    rollout: TEXT_TURN,
    keys: stepKeys(RESPONSE, "usage", "payload", "response_id"),
    plant: "resp_other",
  },
  {
    label: "a usage record's output count",
    rollout: TEXT_TURN,
    keys: stepKeys(RESPONSE, "usage", "payload", "usage", "output_tokens"),
    plant: 999,
  },
  {
    label: "a compaction's window number",
    rollout: COMPACTION,
    keys: stepKeys(COMPACTED, "compacted", "payload", "window_number"),
    plant: 7,
  },
  {
    label: "a compaction's history entry sequence",
    rollout: COMPACTION,
    keys: stepKeys(
      COMPACTED,
      "compacted",
      "payload",
      "replacement_history_metadata",
      0,
      "history_sequence",
    ),
    plant: 50,
  },
  {
    label: "a compaction's latest usage counts",
    rollout: COMPACTION,
    keys: stepKeys(COMPACTED, "compacted", "payload", "latest_token_usage_record", "usage"),
    plant: ZERO_USAGE,
  },
];

/** An owned leaf with the rollout it sits in. */
interface OwnedIn extends Owned {
  readonly rollout: string;
}

function walkPaths(document: SessionDocument): string[] {
  return unsupportedFields(document.trajectory, document.blobs).map((field) => field.path);
}

async function roundTrip(document: SessionDocument, home: string): Promise<SessionDocument> {
  const { path } = await writeInto(home, document);

  return read(path);
}

test.each(OWNED)(
  "$label: a valid conflicting value passes the walk unnamed and comes back as the writer's own",
  async (owned) =>
    expectOwned(await readFixtureDocument(owned.rollout), owned, walkPaths, (document) =>
      withHome((home) => roundTrip(document, home)),
    ),
);

test("an edited text leaves the kept line's metadata as read under the new content", async () => {
  const pristine = await readFixtureDocument(TEXT_TURN);
  const document = replacing(pristine, RESPONSE, (step) => ({
    ...step,
    content: [{ type: "text", text: "Edited answer." }],
  }));
  const kept = stepKeys(RESPONSE, "items", 0);
  await withHome(async (home) => {
    const back = await roundTrip(document, home);
    const was = at(pristine, kept) as JsonObject;
    const now = at(back, kept) as JsonObject;

    expect((now.line as JsonObject).metadata).toEqual((was.line as JsonObject).metadata);
    expect(firstText(now.item as JsonObject)).toBe("Edited answer.");
  });
});

test("edited arguments rebuild the kept call's arguments text alone: its ids, its passthrough, and its line metadata ride as read", async () => {
  const pristine = await readFixtureDocument(TOOL_CALLS);
  const document = replacing(pristine, CALLING, (step) => ({
    ...step,
    actions: (step.actions ?? []).map((action) => ({
      ...action,
      arguments: { cmd: "cat other.txt" },
    })),
  }));
  const kept = stepKeys(CALLING, "items", 1);
  await withHome(async (home) => {
    const back = await roundTrip(document, home);
    const was = at(pristine, kept) as JsonObject;
    const now = at(back, kept) as JsonObject;
    const { arguments: wasArguments, ...wasItem } = was.item as JsonObject;
    const { arguments: nowArguments, ...nowItem } = now.item as JsonObject;

    expect(nowItem).toEqual(wasItem);
    expect(JSON.parse(String(nowArguments))).toEqual({ cmd: "cat other.txt" });
    expect(JSON.parse(String(wasArguments))).toEqual({ cmd: "cat notes.txt" });
    expect((now.line as JsonObject).metadata).toEqual((was.line as JsonObject).metadata);
  });
});

test("an edited output count rebuilds the usage record's counts and total; its identities ride", async () => {
  const pristine = await readFixtureDocument(TEXT_TURN);
  const document = replacing(pristine, RESPONSE, (step) => ({
    ...step,
    metrics: { ...step.metrics, output_tokens: 9 },
  }));
  const payload = stepKeys(RESPONSE, "usage", "payload");
  await withHome(async (home) => {
    const back = await roundTrip(document, home);
    const { usage: wasUsage, ...was } = at(pristine, payload) as JsonObject;
    const { usage: nowUsage, ...now } = at(back, payload) as JsonObject;

    expect(nowUsage).toEqual({ ...(wasUsage as JsonObject), output_tokens: 9, total_tokens: 129 });
    expect({ ...now, turn_token_usage: 0, thread_token_usage: 0 }).toEqual({
      ...was,
      turn_token_usage: 0,
      thread_token_usage: 0,
    });
  });
});

test("a kept line's timestamp is the step's on the first line and the record's own in the middle: a middle message keeps a planted time, the first takes the step's start", async () => {
  const pristine = await readFixtureDocument(TWO_MESSAGES);
  const times = [0, 1, 2].map((index) =>
    stepKeys(THREE_MESSAGES, "items", index, "line", "timestamp"),
  );
  const plants = [
    "2026-03-04T15:00:00.900Z",
    "2026-03-04T15:00:01.075Z",
    "2026-03-04T15:00:01.150Z",
  ];
  const recorded = times.map((keys) => at(pristine, keys));
  expect(plants.filter((plant) => recorded.includes(plant))).toEqual([]);
  const document = times.reduce((doc, keys, index) => planted(doc, keys, plants[index]), pristine);
  expect(walkPaths(document)).toEqual([]);

  await withHome(async (home) => {
    const back = await roundTrip(document, home);

    expect(times.map((keys) => at(back, keys))).toEqual([recorded[0], plants[1], plants[2]]);
  });
});

residueOf("codex", (residue) => {
  // A history entry's keys beside the three settled ones ride while the history stands and go once the writer
  // rebuilds it; an entry still retaining the same item would keep them.
  residue.failing(
    "history-metadata-rebuilt",
    "a history entry's retained source rides through a summary edit that rebuilds the history",
    async () => {
      const pristine = await readFixtureDocument(COMPACTION);
      const entry = stepKeys(
        COMPACTED,
        "compacted",
        "payload",
        "replacement_history_metadata",
        1,
        "retained_source",
      );
      const source = { id: { role: "user" }, revision: "r1", complete: true };
      const document = replacing(planted(pristine, entry, source), COMPACTED, (step) => ({
        ...step,
        compaction: { ...step.compaction, summary: "Shorter summary." },
      }));
      expect(walkPaths(document)).toEqual([]);

      await withHome(async (home) => {
        const back = await roundTrip(document, home);

        expect(at(back, entry)).toEqual(source);
      });
    },
  );

  // Item metadata is open for Codex's fields past the three the writer reads, so a value of another type under
  // one of them rides; the walk would name it by its path or take the record.
  residue.failing(
    "metadata-types",
    "a string under retain_in_children on a kept line's metadata is named on the first pass",
    async () => {
      const pristine = await readFixtureDocument(TEXT_TURN);
      const keys = stepKeys(PERSON, "items", 0, "line", "metadata", "retain_in_children");
      const document = planted(pristine, keys, "yes");

      expect(covered(walkPaths(document), keys.slice(2), undefined)).toBe(true);
    },
  );

  // A call's record index names a kept call item, not a position, so a kept call behind an inserted item reads
  // back with the position the reader gives it, the walk naming nothing; naming it would take the record and the
  // call's identity with it.
  residue.test(
    "call-index-position",
    "a reasoning part inserted before a kept call leaves the call's record standing, and the call reads back at its new position with its item and its identity",
    async () => {
      const pristine = await readFixtureDocument(TOOL_CALLS);
      const document = replacing(pristine, CALLING, (step) => {
        const [text, marker] = step.content ?? [];

        return {
          ...step,
          content: [
            text,
            { type: "reasoning", reasoning: { text: "Thinking first." } },
            marker,
          ].filter((part) => part !== undefined),
        } as Step;
      });
      expect(walkPaths(document)).toEqual([]);

      await withHome(async (home) => {
        const back = await roundTrip(document, home);
        const [was] = stepsOf(pristine)[CALLING]?.actions ?? [];
        const [now] = stepsOf(back)[CALLING]?.actions ?? [];
        const itemId = (document: SessionDocument, index: number) =>
          (at(document, stepKeys(CALLING, "items", index, "item")) as JsonObject).id;

        expect(extensionOf<JsonObject>(was as object)?.item).toBe(1);
        expect(extensionOf<JsonObject>(now as object)?.item).toBe(2);
        expect(itemId(back, 2)).toBe(itemId(pristine, 1) as string);
        expect([now?.action_id, now?.name, now?.arguments]).toEqual([
          was?.action_id,
          was?.name,
          was?.arguments,
        ]);
      });
    },
  );

  // The walk holds a retained usage record's counts to their types, not the record to its required keys, so one
  // lacking thread_id is written as read; the walk would name the record.
  residue.failing(
    "usage-record-keys",
    "a retained usage record lacking thread_id is named on the first pass",
    async () => {
      const pristine = await readFixtureDocument(TEXT_TURN);
      const keys = stepKeys(RESPONSE, "usage", "payload", "thread_id");
      const document = without(pristine, keys);
      expect(at(document, keys)).toBeUndefined();

      expect(covered(walkPaths(document), stepKeys(RESPONSE, "usage").slice(2), undefined)).toBe(
        true,
      );
    },
  );

  // A kept element whose part the edit removed goes with its keys, as silently as the part's own deletion, while
  // the elements that stand keep theirs.
  residue.test(
    "element-keys-removed",
    "removing an image part removes its kept element with its annotations, the text element keeps its own, nothing named",
    async () => {
      const pristine = await readFixtureDocument(IMAGE_TURN);
      const elements = stepKeys(WITH_IMAGE, "items", 0, "item", "content");
      const annotated = [0, 1].reduce(
        (document, index) =>
          planted(document, [...elements, index, "annotations"], [{ kind: index }]),
        pristine,
      );
      const document = replacing(annotated, WITH_IMAGE, (step) => ({
        ...step,
        content: (step.content ?? []).filter((part) => part.type !== "image"),
      }));
      expect(walkPaths(document)).toEqual([]);

      await withHome(async (home) => {
        const back = await roundTrip(document, home);
        const content = at(back, elements) as JsonObject[];

        expect(content.map((element) => [element.type, element.annotations])).toEqual([
          ["input_text", [{ kind: 0 }]],
        ]);
      });
    },
  );
});
