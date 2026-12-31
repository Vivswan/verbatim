// Node's named-export detection misses the package's `asciiJSON = exports` alias, so the module object is the
// default import.
declare module "ascii-json" {
  const asciiJson: {
    /** `JSON.stringify(value)` with every UTF-16 code unit outside ASCII escaped as a lowercase `\uXXXX`, the spelling of Codex's `to_ascii_json_string`. */
    stringify(value: import("../../../shared/json.ts").JsonValue): string;
  };
  export default asciiJson;
}
