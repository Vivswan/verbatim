// A container backend whose controls answer as scripted, so a pick or a measurement is observed apart from what
// this host can mount: the network control passes, or reads an outbound route when `holds` is false; the placement
// control reads the tree bound at the claim and the marker when `places`, else a directory elsewhere; every command
// it is asked to run is logged by kind. Its exits read as a runtime's: 127 absent, anything else broken.

import { readFileSync, statSync } from "node:fs";
import type { FenceBackend, FencedProgram } from "../../../../src/sandbox/fence/select/records.ts";

const PASSING_CHECK = { loopback: true, outbound: { reading: "unreachable", code: "ENETUNREACH" } };
const LEAKING_CHECK = { loopback: true, outbound: { reading: "reachable", code: "connected" } };

/** What a scripted backend's controls read: a tree at the claim or a directory elsewhere, and a fence that holds or one that leaks. */
export interface Scripted {
  readonly places: boolean;
  readonly holds?: boolean;
}

/** A container backend named `tool` whose controls answer as `script` says, every command logged into `log` by kind. */
export function scripted(tool: string, log: string[], script: Scripted): FenceBackend {
  const { places, holds = true } = script;

  return {
    name: "container",
    tool,
    absent: () => undefined,
    exited: (code: number) => (code === 127 ? "absent" : "broken"),
    wrap: (program: FencedProgram) => {
      log.push(`${tool}:${program.plan === undefined ? "network" : "placement"}`);
      let reading: unknown = holds ? PASSING_CHECK : LEAKING_CHECK;
      if (program.plan !== undefined) {
        const { dev, ino } = statSync(program.plan.tree, { bigint: true });
        const marker = readFileSync(program.args[0] ?? "", "utf8");
        reading = places
          ? { cwd: program.cwd, dev: String(dev), ino: String(ino), marker }
          : { cwd: "/elsewhere", dev: "0", ino: "0", marker };
      }
      const line = `${JSON.stringify(reading)}\n`;

      return [process.execPath, "-e", `process.stdout.write(${JSON.stringify(line)})`];
    },
  };
}
