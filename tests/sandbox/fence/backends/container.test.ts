// The image pull is the one network step a container-fenced run needs and the fence itself never takes: a pull
// through the wrong runtime, a pull that did not run the pull command, a failed pull passed over, or a missing
// runtime reported vaguely would each leave the fenced run to fail later with the image absent.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONTAINER_IMAGE, pullImage } from "../../../../src/sandbox/fence/backends/container.ts";

// A runtime that writes its arguments to a log and exits as its name says; PATH is the stub directory alone, so
// a real runtime on this machine is never the one found. The scripts run through their absolute shebang.
function stub(dir: string, tool: string, exit: number): void {
  const script = `#!/bin/sh\necho "$*" >> "${join(dir, `${tool}.log`)}"\nexit ${exit}\n`;
  writeFileSync(join(dir, tool), script);
  chmodSync(join(dir, tool), 0o755);
}

let path: string | undefined;

beforeEach(() => {
  path = process.env.PATH;
});

afterEach(() => {
  process.env.PATH = path;
});

test("the first runtime on PATH pulls the image, docker before podman, and says so", async () => {
  using bin = mkdtempDisposableSync(join(tmpdir(), "verbatim-stub-runtime-"));
  stub(bin.path, "docker", 0);
  stub(bin.path, "podman", 0);
  process.env.PATH = bin.path;
  const notices: string[] = [];

  await pullImage((line) => notices.push(line));

  expect(readFileSync(join(bin.path, "docker.log"), "utf8")).toBe(`pull ${CONTAINER_IMAGE}\n`);
  expect(() => readFileSync(join(bin.path, "podman.log"))).toThrow();
  expect(notices).toEqual([`pulling ${CONTAINER_IMAGE} with docker`]);
});

test("podman pulls when docker is not on PATH", async () => {
  using bin = mkdtempDisposableSync(join(tmpdir(), "verbatim-stub-runtime-"));
  stub(bin.path, "podman", 0);
  process.env.PATH = bin.path;

  await pullImage(() => {});

  expect(readFileSync(join(bin.path, "podman.log"), "utf8")).toBe(`pull ${CONTAINER_IMAGE}\n`);
});

test("a pull that exits non-zero is refused with the tool and the exit code", async () => {
  using bin = mkdtempDisposableSync(join(tmpdir(), "verbatim-stub-runtime-"));
  stub(bin.path, "docker", 3);
  process.env.PATH = bin.path;

  await expect(pullImage(() => {})).rejects.toThrow(`docker pull ${CONTAINER_IMAGE} exited 3`);
});

test("no runtime on PATH is refused naming both", async () => {
  using bin = mkdtempDisposableSync(join(tmpdir(), "verbatim-stub-runtime-"));
  process.env.PATH = bin.path;

  await expect(pullImage(() => {})).rejects.toThrow(
    `no container runtime on PATH to pull ${CONTAINER_IMAGE} with: docker, podman`,
  );
});
