// The example's settings surface, as the build measures it and the derive reads it: the schema the example
// publishes, the three files its script reads, how a file is written, how the script's own report of a file it did
// not load reads, and the turn driven so that report reaches stderr. The schema is published inside the example, so
// nothing is fetched and the one source never varies; it runs one key ahead of the script, as a vendor's schema
// runs ahead of a release, so the build's byte scan has a key to mark absent.

import { basename } from "node:path";
import { reportLines } from "../../../profile/settings/measure/report.ts";
import { publishedSchema } from "../../../profile/settings/measure/schema.ts";
import { shippedScript } from "../../../sandbox/process/util.ts";
import type {
  PublishedSettings,
  ResumeInput,
  SettingsRejection,
  SettingsSpec,
} from "../../contract/harness/harness.ts";
import {
  EXAMPLE_SCRIPT,
  READ_FILE_TOOL,
  SEARCH_FILE_TOOL,
  SETTINGS_FILES,
  SETTINGS_NOT_LOADED,
} from "../harness/records.ts";
import { userTurn } from "./launch.ts";

// Where the example says it publishes its schema: a URL of its own scheme, which nothing fetches.
const SCHEMA_URL = "example://settings.schema.json";

// The epoch: the one instant a source nothing fetches is ever read at.
const PUBLISHED_AT = "1970-01-01T00:00:00.000Z";

// The published schema: every key the script reads, and one it does not.
//   greeting           string, no example, so the build probes its sentinel words
//   hide_tools         strings, two of the script's own tool names as examples
//   verbose            boolean
//   retries            integer, its default and two examples, one under the least the script loads
//   scratch_directory  string, no example: the request's metadata carries the directory's absolute path, and the
//                      script makes it under the workspace after its prompt named the directories, so a later
//                      run's prompt names it
//   unknown_to_binary  boolean, a name the script's bytes lack
const SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "The example harness's settings",
  type: "object",
  properties: {
    greeting: {
      type: "string",
      description: "A word every request carries in its metadata.",
    },
    hide_tools: {
      type: "array",
      description: "Tools left out of every request, by name.",
      items: { type: "string", examples: [READ_FILE_TOOL.name, SEARCH_FILE_TOOL.name] },
    },
    verbose: {
      type: "boolean",
      description: "Whether the example says more on its own output; the request is the same.",
    },
    retries: {
      type: "integer",
      description:
        "How often a failed post is tried again; a file asking for fewer than one is not loaded.",
      default: 3,
      examples: [0, 5],
    },
    scratch_directory: {
      type: "string",
      description:
        "The directory under the workspace the script keeps its scratch in, named in the request's metadata by its path and made once the prompt is framed.",
    },
    unknown_to_binary: {
      type: "boolean",
      description: "A key the schema names ahead of the script, which reads none of it.",
    },
  },
};

/** The schema's text as the example publishes it, the one text the source's digest is of. */
export const SETTINGS_SCHEMA_TEXT = `${JSON.stringify(SCHEMA, null, 2)}\n`;

// The script's report in text output mode: the heading opens the block, each indented line names one file and the
// key it was refused for, and a line that is not indented closes it.
//   Settings not loaded:
//     <path> (retries): must be at least 1
// The one text the build ever reads of the example's surface: the schema at its own URL, read by the shared
// reader so its digest and dereferencing are the build's own, at the epoch.
async function published(): Promise<PublishedSettings> {
  const schema = await publishedSchema(
    SCHEMA_URL,
    async () => SETTINGS_SCHEMA_TEXT,
    () => PUBLISHED_AT,
  );

  return { sources: [schema.source], schema: schema.document, pages: [] };
}

// The script's report blocks on `stderr`, one rejection per entry line; none for a text with no heading.
function rejections(stderr: string): SettingsRejection[] {
  const opens = (line: string) => (line.startsWith(SETTINGS_NOT_LOADED) ? "rejected" : undefined);

  return reportLines(stderr, opens).map(({ kind, line }) => ({ kind, report: line }));
}

async function report(input: ResumeInput): Promise<void> {
  await userTurn(input, "text");
}

/** The example's settings surface: its one published source, the three files, the file's text, the script's report grammar and its marker, the shipped script as the bytes scanned, and the text-mode turn; the script keeps no environment block. */
export const settings: SettingsSpec = {
  published,
  files: SETTINGS_FILES,
  encode: (object) => `${JSON.stringify(object, null, 2)}\n`,
  rejections,
  marker: basename(SETTINGS_FILES.user.path),
  // Every example binary runs the shipped script's `main`: a fetched launcher imports its bundle, a test's variant
  // imports the source. Neither file carries a key name, so the scan reads the script itself.
  scanned: () => shippedScript(EXAMPLE_SCRIPT),
  report,
};
