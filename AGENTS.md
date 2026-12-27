verbatim converts agent trajectories (ATIF) to and from coding-agent harness sessions, and returns the request a harness would send to the model at the next turn.

- Plain ASCII punctuation in every text file; markdown is one line per paragraph, never hard-wrapped.
- No compatibility code: one shape per thing, old shapes deleted outright; the latest line of each harness only.
- Fixtures are hand-authored, never recorded from a real session; a probe's outputs are evidence, never fixtures.
- Every temp directory a script or test creates is removed on every path, failure included; tests run only through `bun run test`.

Pointers: [README.md](README.md) for what it does, [GAPS.md](GAPS.md) for each harness's slots, unstable spans, open gaps, and unverified facts, [CONTRIBUTING.md](CONTRIBUTING.md) for the checks, the test tiers, and adding a harness.
