// Where a cut measured in bytes lands on UTF-8 text: the nearest character boundary at or below a byte count for
// a head, at or above it for a tail, Rust's `str::floor_char_boundary` and `str::ceil_char_boundary`. Not
// truncate-utf8-bytes, which cuts a prefix alone and has no counterpart for the tail.

// A UTF-8 continuation byte is no character boundary; the end of the text is one.
function isBoundary(bytes: Buffer, index: number): boolean {
  return index >= bytes.length || ((bytes[index] as number) & 0xc0) !== 0x80;
}

/** The nearest character boundary at or below `index`, the text's end for an index past it: where a head ends. */
export function floorBoundary(bytes: Buffer, index: number): number {
  let at = Math.min(index, bytes.length);
  while (!isBoundary(bytes, at)) at -= 1;

  return at;
}

/** The nearest character boundary at or above `index`, the text's end for an index past it: where a tail starts. */
export function ceilBoundary(bytes: Buffer, index: number): number {
  let at = Math.min(index, bytes.length);
  while (!isBoundary(bytes, at)) at += 1;

  return at;
}
