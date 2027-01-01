// The config provider plug-in as the chunk of the installed @opencode/core that holds it exports it: the entrypoint
// `@opencode/core/config/plugin/provider` re-exports `Plugin33` from this chunk as `Plugin`, and the entrypoint's
// side-effect imports reach the plug-in host's node hooks (@opencode/plugin's source.node.js imports node:module's
// registerHooks), which Bun lacks, so the bundle imports the chunk and leaves the entrypoint out; the type is the
// entrypoint's own declaration. provider.ts names the chunk (CONFIG_PLUGIN_CHUNK) and provider.test.ts holds the name
// to the entrypoint's import.
declare module "@opencode/core/chunks/skill-r0djzgzk" {
  export const Plugin33: typeof import("@opencode/core/config/plugin/provider").Plugin;
}
