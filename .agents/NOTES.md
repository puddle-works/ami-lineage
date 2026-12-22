# ami-lineage orb notes

Notes for agents working on this repo in an Amp orb. `.agents/setup` keeps
them here rather than writing them into your Amp settings.

- `.agents/setup` installs swamp 20261222.022510.0-sha.113923f9 and Deno
  2.9.7 in `~/.local/bin`, each checked against its published SHA-256.
- Run the tests as CI does: `deno test --allow-read --allow-env --allow-sys
  extensions/models/` and `deno test --allow-read --allow-run .claude/`. The
  `swamp doctor extensions` form in README.md and `make test` need a
  swamp-club credential, like every swamp command except help and version.
- swamp runs here only when the project sets `SWAMP_API_KEY` and
  `SWAMP_SIGNIN_TOKEN`. Without them it stops with `auth_gate_blocked`.
