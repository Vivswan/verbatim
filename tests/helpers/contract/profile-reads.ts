// A profile as a plug-in is handed it at a request: the read answering every model string (ProfilesUnder), and the
// profiles a derive runs under (RequestProfiles), each from one profile, for a test that derives under a fixture.
import type {
  ProfilesUnder,
  RequestProfiles,
} from "../../../src/harnesses/contract/harness/harness.ts";
import type { Profile } from "../../../src/profile/store/records.ts";

/** The read answering `profile` under every model string a writer asks for: what a single-string session's writer composes its whole index under. */
export function underProfile(profile: Profile): ProfilesUnder {
  return async (models) => new Map(models.map((model) => [model, profile]));
}

/** The profiles of a request derived under `profile` alone: the own one and no named one, what a plug-in composing under the asked string reads. */
export function ownProfile(profile: Profile): RequestProfiles {
  return { own: profile, named: new Map() };
}
