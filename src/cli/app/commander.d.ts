// Commander's own companion typings stand in for its default ones under every `commander` import: a command's
// options and arguments type its action from the chain that declared them, choices and parsers included. The
// package is a development dependency; at run time the import is commander itself.
declare module "commander" {
  export * from "@commander-js/extra-typings";
}
