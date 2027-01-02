// The example's script with a listing announced at the opening of one process and again on every later turn: a
// system message after the first user text on every request of the `--turns` mode, and one more after the last
// text where the history holds a second user text; a resume sends none. The build runs it as the binary of an
// example whose derive renders the opening's and whose plug-in declares the announcement.

import { TURNS_MODE } from "../../../src/harnesses/example/harness/records.ts";
import { isJsonObject } from "../../../src/shared/json.ts";
import { ANNOUNCED_TEXT } from "../../harnesses/example/launch/announcing.ts";
import { runPatched } from "./patched_example.ts";

await runPatched((body) => {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const [first, ...rest] = messages;
  const turns = messages.filter(
    (message) =>
      isJsonObject(message) && message.role === "user" && typeof message.content === "string",
  );
  const inProcess = isJsonObject(body.metadata) && body.metadata.user_id === TURNS_MODE;
  if (!inProcess || first === undefined) return body;

  const announcement = { role: "system", content: ANNOUNCED_TEXT };

  return {
    ...body,
    messages: [first, announcement, ...rest, ...(turns.length < 2 ? [] : [announcement])],
  };
});
