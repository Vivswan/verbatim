// The labels the build stores come from agy's own listing, asked inside the fence for the ids the binary spells
// (GAPS `model-labels`, `model-catalog`): a session records the label, so a request under one runs under the id the
// table shows it under. The listing's grammar is pinned on hand-authored output; the binary is a scratch file
// spelling labels the way agy's does. The real binary's listing is the release tier's.
import { expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { omit } from "es-toolkit";
import {
  labelCandidates,
  listingOf,
  modelLabels,
} from "../../../../src/harnesses/antigravity/launch/catalog.ts";
import type { ListingInput } from "../../../../src/harnesses/contract/harness/harness.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { withScratch } from "../harness/shared.ts";

// Each listing case writes a scratch binary and reads it back, so the file runs under the store cap.
setDefaultTimeout(STORE_CAP);

/** agy's own line before the listing, which the reader skips. */
const TALK = "Fetching available models...\n";

/** agy's gateway list variable, the one the listing sets and unsets. */
const GATEWAY_MODELS = "AGY_LLM_GATEWAY_MODELS";

/** The launcher's variables as the build hands them: the gateway list names the string the build asked for. */
const VARIABLES = {
  HOME: "/tmp/example-home",
  AGY_LLM_GATEWAY_URL: "http://127.0.0.1:9/chat/completions#",
  AGY_LLM_GATEWAY_API_KEY: "recorder",
  AGY_LLM_GATEWAY_WIRE_PROTOCOL: "openai",
  [GATEWAY_MODELS]: "probe-model",
  AGY_CLI_DISABLE_AUTO_UPDATE: "true",
};

/** One listing run as the fake binary answers it, by the gateway list it was handed (`undefined` for none). */
type Answers = (models: string | undefined) => { code: number; stdout: string; stderr?: string };

/** One run of the fake binary: its arguments and the variables it was handed. */
interface Run {
  readonly args: readonly string[];
  readonly own: Readonly<Record<string, string>> | undefined;
}

/** A listing input over a binary file spelling `text`, whose runs `answers` scripts; `runs` keeps what each run was handed. */
function inputOver(
  dir: string,
  text: string,
  answers: Answers,
): { input: ListingInput; runs: Run[] } {
  const path = join(dir, "agy");
  writeFileSync(path, text, "latin1");
  const runs: Run[] = [];
  const input: ListingInput = {
    binary: { path, version: "9.9.9" },
    variables: VARIABLES,
    command: async (args, _timeout, own) => {
      runs.push({ args, own });
      const answer = answers(own?.[GATEWAY_MODELS]);

      return { code: answer.code, stdout: answer.stdout, stderr: answer.stderr ?? "" };
    },
  };

  return { input, runs };
}

test("the binary's labels name the candidates, each once and sorted, a dotted name spelled both ways; the listing is read line by line, agy's talk skipped", () => {
  expect(
    labelCandidates("Gemini 9 Argon (High)\u0000Gemini 9 Argon (Low)Claude Opus 9.5 (Medium)"),
  ).toEqual(["claude-opus-9-5", "claude-opus-9.5", "gemini-9-argon"]);
  expect(labelCandidates("no label here")).toEqual([]);
  expect(
    listingOf(`${TALK}gemini-9-argon\tGemini 9 Argon (High)\nclaude-opus-9.5\tclaude-opus-9.5\n`),
  ).toEqual([
    { id: "gemini-9-argon", label: "Gemini 9 Argon (High)" },
    { id: "claude-opus-9.5", label: "claude-opus-9.5" },
  ]);
});

// The two listings agy is asked for: its gateway list set to the candidates, then no gateway list at all (its
// defaults), each under the launcher's other variables; the table is every line whose label is not the id, an id
// listed twice once, since a candidate echoed back unlabeled is agy knowing no label for it, not a fact about it.
test("the labels are the labeled lines of the candidates listing and the defaults listing, each id once, asked under the launcher's variables with the gateway list set to the candidates and then unset", async () => {
  await withScratch(async (dir) => {
    const { input, runs } = inputOver(
      dir,
      "Gemini 9 Argon (High)\u0000Gemini 9 Argon (Low)Claude Opus 9.5 (Medium)",
      (models) =>
        models === undefined
          ? {
              code: 0,
              stdout: `${TALK}gemini-8-preview\tGemini 8\ngemini-7-preview\tgemini-7-preview\ngemini-9-argon\tGemini 9 Argon (High)\n`,
            }
          : {
              code: 0,
              stdout: `${TALK}gemini-9-argon\tGemini 9 Argon (High)\nclaude-opus-9.5\tclaude-opus-9.5\nclaude-opus-9-5\tclaude-opus-9-5\ngemini-orchestrator\tOrchestrator\n`,
            },
    );

    expect(await modelLabels(input)).toEqual([
      { id: "gemini-9-argon", label: "Gemini 9 Argon (High)" },
      { id: "gemini-orchestrator", label: "Orchestrator" },
      { id: "gemini-8-preview", label: "Gemini 8" },
    ]);
    expect(runs).toEqual([
      {
        args: ["models"],
        own: {
          ...VARIABLES,
          AGY_LLM_GATEWAY_MODELS: "claude-opus-9-5,claude-opus-9.5,gemini-9-argon",
        },
      },
      { args: ["models"], own: omit(VARIABLES, ["AGY_LLM_GATEWAY_MODELS"]) },
    ]);
  });
});

test("a listing that failed or printed no model line, and a binary spelling no label, refuse by name: a silent listing is no table", async () => {
  await withScratch(async (dir) => {
    const labels = "Gemini 9 Argon (High)";
    const failing = inputOver(dir, labels, () => ({
      code: 3,
      stdout: `${TALK}gemini-9-argon\tGemini 9 Argon (High)\n`,
      stderr: "no gateway\n",
    }));
    await expect(modelLabels(failing.input)).rejects.toThrow(
      "agy models under the binary's candidates exited 3 with 1 model lines: no gateway",
    );
    const silent = inputOver(dir, labels, (models) =>
      models === undefined
        ? { code: 0, stdout: TALK }
        : { code: 0, stdout: `${TALK}gemini-9-argon\tGemini 9 Argon (High)\n` },
    );
    await expect(modelLabels(silent.input)).rejects.toThrow(
      "agy models under no gateway list exited 0 with 0 model lines",
    );
    const unlabeled = inputOver(dir, "no label in this binary", () => ({ code: 0, stdout: TALK }));
    await expect(modelLabels(unlabeled.input)).rejects.toThrow("spells no model label");
    expect(unlabeled.runs).toEqual([]);
  });
});
