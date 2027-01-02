// The network control a fence must pass before it is trusted: loopback answers, and a connect to an address nothing
// should route fails for want of a route. The script that runs it is check.ts: a module bundled into another script
// shares that script's import.meta.url, so an entry guard here would fire at the other script's import.

import { connect, createServer, type Server } from "node:net";
import { Option, Schema } from "effect";
import { once } from "es-toolkit";
import type { Fence } from "../../../profile/store/records.ts";
import type { NetworkCheck, OutboundProbe, OutboundReading } from "../select/records.ts";

const LOOPBACK = "127.0.0.1";
const OUTBOUND_HOST = "192.0.2.1";
const OUTBOUND_PORT = 9;
const DEADLINE_MS = 1500;
const CONNECTED = "connected";
const TIMEOUT = "timeout";
const NO_ROUTE: ReadonlySet<string> = new Set(["ENETUNREACH"]);
const ANSWERED: ReadonlySet<string> = new Set([CONNECTED, "ECONNREFUSED", "ECONNRESET"]);
// A probe's reading is decided from its code (`outboundReadingOf`), so a check claiming a reading its code does
// not support is not one.
const READING_FITS_CODE = Schema.makeFilter(
  (probe: OutboundProbe) => probe.reading === outboundReadingOf(probe.code),
  { expected: "an outbound reading its code supports" },
);
// The control as JSON spells it, the check script's line or a result file's field, the reading held to its code;
// private, so the published declarations carry no schema type (a consumer compiling them on ES2025 would fail inside
// effect's crypto declarations): the records module takes `isNetworkCheck`.
const NetworkCheckSchema = Schema.Struct({
  loopback: Schema.Boolean,
  outbound: Schema.Struct({
    reading: Schema.Literals(["unreachable", "reachable", "undecided"]),
    code: Schema.String,
  }).check(READING_FITS_CODE),
}) satisfies Schema.Schema<NetworkCheck>;
/** How a protocol record of the sandbox's is decoded: a key no field names refuses it. */
export const EXACT = { onExcessProperty: "error" } as const;
const decodeNetworkCheck = Schema.decodeUnknownOption(NetworkCheckSchema, EXACT);

// What the socket said: `connected`, `timeout`, or the error's code. is-port-reachable is the library for a connect
// with a deadline, refused for its one boolean: ENETUNREACH (no route) and ECONNREFUSED (a host answered) are both
// `false` to it. `outboundReadingOf` tells them apart by the code.
function attempt(port: number, host: string): Promise<string> {
  return new Promise((settle) => {
    const socket = connect(port, host);
    // The first of the timeout, the connect and the error settles the attempt; the others find the socket gone.
    const finish = once((code: string): void => {
      socket.destroy();
      settle(code);
    });
    socket.setTimeout(DEADLINE_MS, () => finish(TIMEOUT));
    socket.once("connect", () => finish(CONNECTED));
    socket.once("error", (error: NodeJS.ErrnoException) => finish(error.code ?? error.message));
  });
}

function listen(): Promise<Server> {
  return new Promise((settle, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, LOOPBACK, () => settle(server));
  });
}

async function loopbackAnswers(): Promise<boolean> {
  const server = await listen();
  try {
    const address = server.address();
    if (address === null || typeof address === "string") return false;

    return (await attempt(address.port, LOOPBACK)) === CONNECTED;
  } finally {
    server.close();
  }
}

/**
 * What an outbound connection's outcome shows: no route, an answering host, or nothing conclusive. ENETUNREACH alone
 * is no route: a router's ICMP can say EHOSTUNREACH on a connected host, and silence proves nothing either way.
 */
export function outboundReadingOf(code: string): OutboundReading {
  if (NO_ROUTE.has(code)) return "unreachable";

  return ANSWERED.has(code) ? "reachable" : "undecided";
}

// The address is TEST-NET-1 (RFC 5737), reserved for documentation: a host answering it, even to refuse, shows a
// network the fence left open.
async function outboundProbe(): Promise<OutboundProbe> {
  const code = await attempt(OUTBOUND_PORT, OUTBOUND_HOST);

  return { reading: outboundReadingOf(code), code };
}

/** Run both halves of the control where this process is. */
export async function checkNetwork(): Promise<NetworkCheck> {
  return { loopback: await loopbackAnswers(), outbound: await outboundProbe() };
}

/** The proof a fenced program runs before anything else: under a fence, the control, which must hold, else the failure that stops the run; under none, no control and no claim. */
export async function provedFence(
  fence: Fence,
): Promise<{ readonly check: NetworkCheck | undefined } | { readonly failure: string }> {
  if (fence === "none") return { check: undefined };

  const check = await checkNetwork();

  return fenceHolds(check)
    ? { check }
    : { failure: `the ${fence} fence did not hold: ${describeCheck(check)}` };
}

/** A check as JSON gives it back, or nothing when it is not one: the shape, and the reading held to its code. */
export function parseNetworkCheck(value: unknown): NetworkCheck | undefined {
  return Option.getOrUndefined(decodeNetworkCheck(value));
}

/** Whether a value is a check as JSON gives it back, exactly: what a result file's `check` field is held to. */
export function isNetworkCheck(value: unknown): value is NetworkCheck {
  return Option.isSome(decodeNetworkCheck(value));
}

/** True when the reading proves a fence: loopback answered and the outbound connection had no route. */
export function fenceHolds(check: NetworkCheck): boolean {
  return check.loopback && check.outbound.reading === "unreachable";
}

/** The reading in one line, for a notice or a refusal. */
export function describeCheck(check: NetworkCheck): string {
  const loopback = check.loopback ? "loopback answered" : "loopback did not answer";

  return `${loopback}; an outbound connection was ${check.outbound.reading} (${check.outbound.code})`;
}
