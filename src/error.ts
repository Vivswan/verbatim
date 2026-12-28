// What a caught value says: an Error's message, and any other thrown value as String() spells it. Every refusal that
// quotes a failure reads it through here, so an Error is never quoted with the `Error: ` String() puts in front.

/** The text of a caught value: an Error's message, anything else as String() spells it. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
