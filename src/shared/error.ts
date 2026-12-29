// What a caught value says: an Error's message, and any other thrown value as String() spells it. Every refusal that
// quotes a failure reads it through here, so an Error is never quoted with the `Error: ` String() puts in front.

/** The text of a caught value: an Error's message, anything else as String() spells it. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A fetch refused because the vendor does not serve the version asked: a release manifest that offers another
 * version in its place, or a registry with no tarball for it, unpublished or never published. `served` is the
 * version the vendor names instead, which a manifest does and a registry's 404 does not.
 */
export class UnservedVersionError extends Error {
  readonly asked: string;
  readonly served: string | undefined;

  constructor(message: string, asked: string, served?: string) {
    super(message);
    this.name = "UnservedVersionError";
    this.asked = asked;
    this.served = served;
  }
}
