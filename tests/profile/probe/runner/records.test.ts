// The probe runner dispatches on a step's `type` alone, and TypeScript lets two union members share a tag: a second
// `compact` shape would narrow to a union of both, compile through an exhaustive switch, and run as the first with
// no error anywhere. The source cannot say "one shape per tag". `SharedTag` is every tag two shapes share, `never`
// when there is none, and the first constant below holds only while it is `never`. The second holds only while
// `ProbeStep` has members at all, since `SharedTag` is also `never` over an empty union. The typecheck is the test.
import type { ProbeStep } from "../../../../src/profile/probe/runner/records.ts";

type SameShape<U, Each = U> = Each extends unknown ? ([U] extends [Each] ? true : false) : never;
type SharedTag = {
  [T in ProbeStep["type"]]: [SameShape<Extract<ProbeStep, { type: T }>>] extends [true] ? never : T;
}[ProbeStep["type"]];

export const NO_SHARED_TAG: [SharedTag] extends [never] ? true : false = true;
export const HAS_SHAPES: [ProbeStep] extends [never] ? false : true = true;
