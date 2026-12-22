# 2. Pin swamp in CI and in the orb setup

## Status

Accepted, 22 December 2026.

## Context

The independent review of 2026.12.22.1 raised two small findings. First, the
publish dry run in CI installed whatever swamp was newest, through
`curl https://swamp-club.com/install.sh | sh`, because puddle-tooling's
`publish.yml@v0.1.1` takes no swamp version. The orb setup pinned an older
swamp, so CI and the orb could check the extension with different swamp
releases, and CI ran a downloaded script it had not checked. Second,
`.agents/setup` appended notes to `~/.config/amp/AGENTS.md`, changing the
user's own Amp settings outside this repo.

No tagged puddle-tooling release (v0.1.0 to v0.2.3) can pin swamp. Its
untagged main, commit `b805d2c07150ba384c977e72d0ebd4d683e0faf9` (18 Dec 2026),
adds `swamp-version` and `swamp-sha256` inputs and checks the binary's
SHA-256 before running it.

## Decision

- CI calls `publish.yml` at commit `b805d2c07150ba384c977e72d0ebd4d683e0faf9`,
  with `tooling-ref` set to the same commit, `swamp-version`
  `v20261222.022510.0-sha.113923f9` and `swamp-sha256`
  `d278ca1fbbdcda822f5f93041488627b45be345b58f460530158df6be81ace90` (from
  that release's `checksums.txt`). No warnings are accepted.
- `.agents/setup` installs the same swamp release from its release tarball,
  checked against the tarball's published SHA-256. `.swamp.yaml` names the
  same release.
- `.agents/setup` no longer writes under `~/.config/amp`. Its notes for
  agents live in `.agents/NOTES.md`.

A full commit SHA is a firmer pin than a tag: a tag can be moved, a commit
cannot. The commit is untagged, which is why it is named in full here.

## Consequences

- CI and the orb check the extension with the same swamp release, and
  neither runs a downloaded script without checking it.
- Moving to a newer swamp means changing the version and both checksums in
  `.github/workflows/ci.yml` and `.agents/setup`, and `.swamp.yaml`, together.
- Moving the publish workflow to a puddle-tooling tag later is optional. It
  would only add a readable name; the commit pin already fixes what runs.
- The contracts and guardrails checks still use puddle-tooling v0.1.1; this
  decision covers only the publish job.
