// Shared by the voices: the serial's digits every answer id is built on, and the error envelope both OpenAI
// endpoints answer a refused body with. The null param and code in that envelope are the recorder's choice.
import type { JsonObject } from "../../request/records.ts";

const SERIAL_WIDTH = 6;

/** The call's serial as the fixed-width digits of an answer id; each voice adds its prefix and separator. */
export function serialDigits(serial: number): string {
  return String(serial).padStart(SERIAL_WIDTH, "0");
}

/** The OpenAI error envelope for a refused body: the message under `error`, param and code null. */
export function openaiError(message: string): JsonObject {
  return { error: { message, type: "invalid_request_error", param: null, code: null } };
}
