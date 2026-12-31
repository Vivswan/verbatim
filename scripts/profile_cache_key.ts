// What names one job's built profile in the release gate's actions/cache, in GitHub's step-output grammar:
//   key=profile-<runner os>-<runner arch>-<fence>-<harness>@<version>-<key file name>-<probe digest>
//   path=<the profile's file under the cache root>
// The key file name is the model's file name, then `@` and the provider's where the job's route is a provider
// identity the plug-in declares (keyFileName, the store's own spelling), so the two routes of a string never share an
// entry.
// The digest is probeDigest (src/profile/build/build.ts), the one the build writes into the profile.
// It hashes, under the model, the plug-in's probe suites and dialect, with the suite trajectories and members,
// the slot rules' identity, the unstable-span leaves and the declared providers.
// A changed probe source moves the digest and the key.
// A changed comment or page moves neither, and the tier keeps a stored profile built under the current digest.
// The fence is in the key since a profile records the fence it was built in.
// The model is in the key since each matrix job builds one model's profile.
// The runner is the two variables GitHub sets on every runner, as the binaries cache names it.
import { readFileSync } from "node:fs";
import { Argument, Command } from "commander";
import { declaredProvider } from "../src/api/profile/harnesses.ts";
import { printHarnessRef } from "../src/harnesses/contract/records.ts";
import { probeDigest } from "../src/profile/build/build.ts";
import {
  cacheRoot,
  type Fence,
  keyFileName,
  type ProfileKey,
  profilePath,
} from "../src/profile/store/records.ts";
import { messageOf } from "../src/shared/error.ts";
import { type Pin, pinForRun, pinsOf } from "../tests/helpers/repo/pins.ts";

const PREFIX = "profile";
// The fences the tier builds in: a profile built in none could have reached the network, and auto names none.
const FENCES: readonly Exclude<Fence, "none">[] = ["bwrap", "unshare", "container"];

function fail(message: string): never {
  process.stderr.write(`profile_cache_key: ${message}\n`);
  process.exit(1);
}

// A variable GitHub sets on every runner, refused by name where it is unset, since the key names the runner by it.
function runnerVariable(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "")
    fail(`${name} is not set; the key names the runner by it`);

  return value;
}

// The pin the file holds for the job's harness, held to the job's model string as the tier holds its run.
function pinOfFile(file: string, harness: string, model: string): Pin {
  let pins: Pin[];
  try {
    pins = pinsOf(readFileSync(file, "utf8"));
  } catch (error) {
    fail(`${file}: ${messageOf(error)}`);
  }

  try {
    return pinForRun(pins, harness, model, file);
  } catch (error) {
    fail(messageOf(error));
  }
}

// The provider identity the job's route is, held to the plug-in's declarations as `profile build --provider` holds
// it; the launcher's own route where the argument is absent or empty (the e2e job passes its variable as given).
function routeOf(pin: Pin, provider: string | undefined): string | undefined {
  try {
    return declaredProvider(
      pin.plugin,
      provider === undefined || provider === "" ? undefined : provider,
    );
  } catch (error) {
    fail(messageOf(error));
  }
}

function printEntry(
  file: string,
  harness: string,
  model: string,
  fence: Exclude<Fence, "none">,
  provider: string | undefined,
): void {
  const os = runnerVariable("RUNNER_OS");
  const arch = runnerVariable("RUNNER_ARCH");
  const pin = pinOfFile(file, harness, model);
  const route = routeOf(pin, provider);
  const key: ProfileKey = {
    harness: { name: pin.plugin.name, version: pin.version },
    model,
    ...(route === undefined ? {} : { provider: route }),
  };
  let path: string;
  try {
    path = profilePath(cacheRoot(process.env), key);
  } catch (error) {
    fail(messageOf(error));
  }

  const name = [
    PREFIX,
    os,
    arch,
    fence,
    printHarnessRef(key.harness),
    keyFileName(key),
    probeDigest(pin.plugin, model),
  ].join("-");
  process.stdout.write(`key=${name}\npath=${path}\n`);
}

new Command("profile_cache_key")
  .argument("<pins file>", "the pins file the release tier reads")
  .argument("<harness>", "the job's harness, one the file pins")
  .argument("<model>", "the job's run: the probe name, or a string the pin lists")
  .addArgument(new Argument("<fence>", "the fence the tier builds in").choices(FENCES))
  .argument(
    "[provider]",
    "the provider identity the job's route is, one the plug-in declares; absent or empty, the launcher's own",
  )
  .action(printEntry)
  .parse();
