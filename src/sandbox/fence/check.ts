// The control run inside a fence before it is trusted, and the shipped script that runs it there: a loopback
// listener must answer, and a connect to an address nothing should route must fail at the stack for want of a
// route, ENETUNREACH alone: a router's ICMP can say EHOSTUNREACH on a connected host. The address is from TEST-NET-1
// (RFC 5737), reserved for documentation; a host that answers it, even with a refusal, shows a network the fence
// left open, and silence proves nothing either way.

import { connect, createServer, type Server } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isJsonObject } from "../../json.ts";
import type { NetworkCheck, OutboundProbe, OutboundReading } from "./records.ts";

const LOOPBACK = "127.0.0.1";
const ROUTABLE_HOST = "192.0.2.1";
const ROUTABLE_PORT = 9;
const DEADLINE_MS = 1500;
const CONNECTED = "connected";
const TIMEOUT = "timeout";
const NO_ROUTE: ReadonlySet<string> = new Set(["ENETUNREACH"]);
const ANSWERED: ReadonlySet<string> = new Set([CONNECTED, "ECONNREFUSED", "ECONNRESET"]);

// What the socket said: `connected`, `timeout`, or the error's code.
function attempt(port: number, host: string): Promise<string> {
  return new Promise((settle) => {
    const socket = connect(port, host);
    let settled = false;
    const finish = (code: string): void => {
      if (settled) return;

      settled = true;
      socket.destroy();
      settle(code);
    };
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

/** What a routable connect's outcome shows: a route error, an answering host, or nothing conclusive. */
export function outboundReadingOf(code: string): OutboundReading {
  if (NO_ROUTE.has(code)) return "unreachable";

  return ANSWERED.has(code) ? "reachable" : "undecided";
}

async function outboundProbe(): Promise<OutboundProbe> {
  const code = await attempt(ROUTABLE_PORT, ROUTABLE_HOST);

  return { reading: outboundReadingOf(code), code };
}

/** Run both halves of the control where this process is. */
export async function checkNetwork(): Promise<NetworkCheck> {
  return { loopback: await loopbackAnswers(), outbound: await outboundProbe() };
}

/**
 * A check as JSON gives it back, the script's line or a result file's field, or nothing when it is not one. The
 * reading is decided from the code here, so a check claiming a reading its code does not support is not one.
 */
export function parseNetworkCheck(value: unknown): NetworkCheck | undefined {
  if (!isJsonObject(value) || typeof value.loopback !== "boolean") return undefined;

  const { outbound } = value;
  if (!isJsonObject(outbound) || typeof outbound.code !== "string") return undefined;

  const reading = outboundReadingOf(outbound.code);
  if (outbound.reading !== reading) return undefined;

  return { loopback: value.loopback, outbound: { reading, code: outbound.code } };
}

/** True when the reading proves a fence: loopback answered and the routable connect had no route. */
export function fenceHolds(check: NetworkCheck): boolean {
  return check.loopback && check.outbound.reading === "unreachable";
}

/** The reading in one line, for a notice or a refusal. */
export function describeCheck(check: NetworkCheck): string {
  const loopback = check.loopback ? "loopback answered" : "loopback did not answer";

  return `${loopback}; a routable connect was ${check.outbound.reading} (${check.outbound.code})`;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  process.stdout.write(`${JSON.stringify(await checkNetwork())}\n`);
}
