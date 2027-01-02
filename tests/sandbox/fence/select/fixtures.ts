// A container backend whose controls answer as scripted, so a pick or a measurement is observed apart from what
// this host can mount: the network control passes, or reads an outbound route when `holds` is false; the placement
// control reads the tree shown at the claim and the marker when `places`, making the control's writes in the tree
// when the plan binds it (a layered lower takes none), else a directory elsewhere; every command it is asked to run
// is logged by kind.
//
// Its exits read as a runtime's: 127 absent, anything else broken; its prepare and release do nothing, or throw the
// message scripted for them.
//
// And a runtime stub on PATH, a docker or podman whose subcommands exit as scripted, for the pick's and the fetch's
// reading of a client.

import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { quote } from "shlex";
import { CONTAINER_IMAGE } from "../../../../src/sandbox/fence/backends/container.ts";
import {
  SHOWN_TEXT,
  TREE_FILES,
  WRITTEN_TEXT,
} from "../../../../src/sandbox/fence/control/placement.ts";
import { shownTree } from "../../../../src/sandbox/fence/select/plan.ts";
import type { FenceBackend, FencedProgram } from "../../../../src/sandbox/fence/select/records.ts";

/** The network control's reading under a fence that holds: the loopback up, the outbound route unreachable. */
export const PASSING_CHECK = {
  loopback: true,
  outbound: { reading: "unreachable", code: "ENETUNREACH" },
};

// The reading under a fence that leaks: the outbound route reachable.
const LEAKING_CHECK = { loopback: true, outbound: { reading: "reachable", code: "connected" } };

/** A runtime stub's answers where its store holds the image: `info` and `image inspect` exit 0. */
export const HOLDING = { info: 0, image: 0 };

/** A runtime stub's answers where its store lacks the image: `image inspect` exits 1 (any non-zero reads as lacking) and the pull 0. */
export const LACKING = { info: 0, image: 1, pull: 0 };

/** What a fetch logs at a stub whose store holds the image. */
export const INSPECTED = `info\nimage inspect ${CONTAINER_IMAGE}\n`;

/** What a fetch logs at a stub whose store lacks the image: the inspect, then the pull. */
export const PULLED = `${INSPECTED}pull ${CONTAINER_IMAGE}\n`;

/** What a scripted backend's controls read: a tree at the claim or a directory elsewhere, a fence that holds or one that leaks, and what its prepare or its release throws, when one does. */
export interface Scripted {
  readonly places: boolean;
  readonly holds?: boolean;
  readonly unprepared?: string;
  readonly unreleased?: string;
}

/** A container backend named `tool` whose controls answer as `script` says, every command logged into `log` by kind. */
export function scripted(tool: string, log: string[], script: Scripted): FenceBackend {
  const { places, holds = true, unprepared, unreleased } = script;

  return {
    name: "container",
    tool,
    absent: () => undefined,
    exited: (code: number) => (code === 127 ? "absent" : "broken"),
    prepare: () => {
      if (unprepared !== undefined) throw new Error(unprepared);
    },
    release: () => {
      if (unreleased !== undefined) throw new Error(unreleased);
    },
    wrap: (program: FencedProgram) => {
      log.push(`${tool}:${program.plan === undefined ? "network" : "placement"}`);
      let reading: unknown = holds ? PASSING_CHECK : LEAKING_CHECK;
      if (program.plan !== undefined) {
        const tree = shownTree(program.plan.workspace);
        const marker = readFileSync(program.args[0] ?? "", "utf8");
        if (places && program.plan.workspace.kind === "bind") {
          writeFileSync(join(tree, TREE_FILES.written), WRITTEN_TEXT);
          writeFileSync(join(tree, TREE_FILES.shown), WRITTEN_TEXT);
          unlinkSync(join(tree, TREE_FILES.removed));
        }
        reading = places
          ? { cwd: program.cwd, shown: SHOWN_TEXT, marker }
          : { cwd: "/elsewhere", shown: "", marker };
      }
      const line = `${JSON.stringify(reading)}\n`;

      return [process.execPath, "-e", `process.stdout.write(${JSON.stringify(line)})`];
    },
  };
}

// What a runtime stub answers a command with: its exit code, or what it prints on stdout and then its exit code.
type StubAnswer = number | { readonly prints: string; readonly exit: number };

/** A runtime stub named `tool` under `dir`: it appends its arguments to `<tool>.log` there and answers its first argument as `answers` says, exiting 1 for any other command, so one the case did not expect shows. */
export function stubRuntime(
  dir: string,
  tool: string,
  answers: Readonly<Record<string, StubAnswer>>,
): void {
  const arms = Object.entries(answers).map(([command, answer]) => {
    const { prints, exit } =
      typeof answer === "number" ? { prints: undefined, exit: answer } : answer;
    const say = prints === undefined ? "" : `printf '%s' ${quote(prints)}; `;

    return `  ${quote(command)}) ${say}exit ${exit} ;;\n`;
  });
  const log = quote(join(dir, `${tool}.log`));
  const script = `#!/bin/sh\necho "$*" >> ${log}\ncase "$1" in\n${arms.join("")}esac\nexit 1\n`;
  writeFileSync(join(dir, tool), script, { mode: 0o755 });
}
