// Node's named-export detection misses the package's `asciiJSON = exports` alias, so the module object is the
// default import.
declare module "ascii-json" {
  const asciiJson: {
    /** `JSON.stringify(value)` with every UTF-16 code unit outside ASCII escaped as a lowercase `\uXXXX`, the spelling of Codex's `to_ascii_json_string`. */
    stringify(value: import("../../../shared/json.ts").JsonValue): string;
    /** `text` with every UTF-16 code unit outside ASCII escaped as a lowercase `\uXXXX`, what `stringify` applies to `JSON.stringify`'s output. */
    escapeNonAsciis(text: string): string;
  };
  export default asciiJson;
}
