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
- `.agents/setup` installs the same swamp release from its release tarball on
  `artifacts.swamp-club.com`, and Deno 2.9.7 from its release zip. Both
  digests are stored in the script and checked before anything is unpacked;
  no checksum is fetched at run time. `.swamp.yaml` names the same release.

Which checksum lives where:

| What | Where it is stored | Digest |
|---|---|---|
| swamp `swamp-linux-x86_64` binary (GitHub release) | `.github/workflows/ci.yml`, `swamp-sha256` | `d278ca1fbbdcda822f5f93041488627b45be345b58f460530158df6be81ace90` |
| swamp linux x86_64 tarball (artifacts.swamp-club.com) | `.agents/setup`, `SWAMP_TARBALL_SHA256` | `a0a8559b3634f8121cdce327d3537dd205a05a490eae70527a89ad19cb552c92` |
| Deno 2.9.7 `deno-x86_64-unknown-linux-gnu.zip` | `.agents/setup`, `DENO_ZIP_SHA256` | `c6527f24f4b16031d3ae4fa9f658d5f11534c8d84ce7dc8502420280919c3490` |

The two swamp digests differ because they cover different files of the same
release. The Deno digest is the one Deno publishes in that release's
`.zip.sha256sum`, identical on dl.deno.land and GitHub. CI's Deno comes from
`denoland/setup-deno` at the pinned version, not from this table.
- `.agents/setup` no longer writes under `~/.config/amp`. Its notes for
  agents live in `.agents/NOTES.md`.

A full commit SHA is a firmer pin than a tag: a tag can be moved, a commit
cannot. The commit is untagged, which is why it is named in full here.

## Consequences

- CI and the orb check the extension with the same swamp release, and
  neither runs a downloaded script without checking it.
- `.github/workflows/ci.yml`, `.agents/setup` and `.swamp.yaml` must name the
  same swamp release. Moving to a newer swamp means changing the version in all
  three and both swamp digests, together; moving Deno means changing
  `DENO_VERSION`, `DENO_ZIP_SHA256` and CI's `deno-version` together.
- Moving the publish workflow to a puddle-tooling tag later is optional. It
  would only add a readable name; the commit pin already fixes what runs.
- The contracts and guardrails checks still use puddle-tooling v0.1.1; this
  decision covers only the publish job.
